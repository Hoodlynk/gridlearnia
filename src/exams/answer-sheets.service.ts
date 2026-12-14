import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { BrandingService } from '../export/branding.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  BUBBLE,
  buildSheet,
  MARKER,
  markerCentres,
  marksFromSheet,
  PAGE,
  QR,
} from './answer-sheet';
import { renderAnswerSheetsPdf } from './answer-sheet-pdf';
import { ScanSheetsDto } from './dto/answer-sheets.dto';
import { OnlineTestsService } from './online-tests.service';
import { layoutPaper, PaperVersion } from './paper-layout';
import { QuestionScoresService } from './question-scores.service';

/**
 * Printed answer sheets for an assessment set from a paper, and marks from
 * the sheets once they are filled in and scanned. The reading itself happens
 * on the teacher's device; this side lays the sheets out and turns the
 * filled bubbles into marks, so it never trusts the device's idea of an answer.
 */
@Injectable()
export class AnswerSheetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branding: BrandingService,
    private readonly tests: OnlineTestsService,
    private readonly questionScores: QuestionScoresService,
  ) {}

  private async assessment(tenantId: string, id: string) {
    const a = await this.prisma.assessment.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: {
        id: true,
        name: true,
        classId: true,
        examPaperId: true,
        subject: { select: { name: true } },
        class: { select: { name: true, grade: { select: { name: true } } } },
      },
    });
    if (!a) throw new NotFoundException('Assessment not found');
    if (!a.examPaperId) {
      throw new BadRequestException('Answer sheets need an assessment set from a paper');
    }
    return { ...a, examPaperId: a.examPaperId };
  }

  private async sheetFor(paperId: string, version: PaperVersion) {
    const questions = await this.tests.questions(paperId);
    if (questions.length === 0) throw new BadRequestException('The paper has no questions');
    const paper = await this.prisma.examPaper.findUnique({
      where: { id: paperId },
      select: { sections: true },
    });
    const sections = (Array.isArray(paper?.sections) ? paper.sections : []) as {
      id: string;
      title: string;
    }[];
    const placed = layoutPaper(paperId, sections, questions, version);
    return { questions, ...buildSheet(placed, version) };
  }

  private students(tenantId: string, classId: string, only?: string[]) {
    return this.prisma.enrollment.findMany({
      where: {
        tenantId,
        classId,
        status: 'ENROLLED',
        ...(only?.length ? { id: { in: only } } : {}),
      },
      select: {
        id: true,
        student: { select: { admissionNumber: true, firstName: true, lastName: true } },
      },
      orderBy: [{ rollNumber: 'asc' }, { student: { lastName: 'asc' } }],
    });
  }

  async pdf(tenantId: string, id: string, version: PaperVersion, enrollmentIds?: string[]) {
    const a = await this.assessment(tenantId, id);
    const [{ layout }, enrollments, brand] = await Promise.all([
      this.sheetFor(a.examPaperId, version),
      this.students(tenantId, a.classId, enrollmentIds),
      this.branding.forTenant(tenantId),
    ]);
    if (enrollments.length === 0) throw new BadRequestException('No students are in this class');
    const className = [a.class.grade?.name, a.class.name].filter(Boolean).join(' ');
    const buffer = await renderAnswerSheetsPdf({
      schoolName: brand.schoolName,
      assessmentId: a.id,
      title: a.name,
      subject: a.subject.name,
      className,
      layout,
      students: enrollments.map((e) => ({
        enrollmentId: e.id,
        name: `${e.student.firstName} ${e.student.lastName}`,
        admissionNumber: e.student.admissionNumber,
      })),
    });
    const base = `${a.subject.name} ${a.name} ${className} answer sheets`
      .replace(/[^\w\- ]+/g, '')
      .trim()
      .replace(/\s+/g, '-');
    return {
      buffer,
      fileName: `${base}${version !== 'A' ? `-version-${version}` : ''}.pdf`,
      contentType: 'application/pdf',
    };
  }

  /** Where everything is on the sheet, for the reader, and who is in the class. */
  async layout(tenantId: string, id: string, version: PaperVersion) {
    const a = await this.assessment(tenantId, id);
    const [{ layout }, enrollments] = await Promise.all([
      this.sheetFor(a.examPaperId, version),
      this.students(tenantId, a.classId),
    ]);
    return {
      assessmentId: a.id,
      name: a.name,
      version,
      page: PAGE,
      markers: markerCentres(),
      markerSize: MARKER.size,
      qr: QR,
      bubbleRadius: BUBBLE.radius,
      pages: layout.pages,
      students: enrollments.map((e) => ({
        enrollmentId: e.id,
        name: `${e.student.firstName} ${e.student.lastName}`,
        admissionNumber: e.student.admissionNumber,
      })),
    };
  }

  /** Marks from the bubbles read off each student's sheet; written-answer marks only where filled in. */
  async scan(tenantId: string, id: string, dto: ScanSheetsDto) {
    const a = await this.assessment(tenantId, id);
    const inClass = new Set((await this.students(tenantId, a.classId)).map((e) => e.id));
    if (dto.sheets.some((s) => !inClass.has(s.enrollmentId))) {
      throw new BadRequestException('A sheet is for a student who is not in this class');
    }
    const byVersion = new Map<PaperVersion, Awaited<ReturnType<typeof this.sheetFor>>>();
    const entries: { enrollmentId: string; questionId: string; score: number }[] = [];
    const seen = new Set<string>();
    for (const sheet of dto.sheets) {
      if (seen.has(sheet.enrollmentId)) {
        throw new BadRequestException('A student appears twice: send each student once');
      }
      seen.add(sheet.enrollmentId);
      let built = byVersion.get(sheet.version);
      if (!built) {
        built = await this.sheetFor(a.examPaperId, sheet.version);
        byVersion.set(sheet.version, built);
      }
      for (const [rowId, picks] of Object.entries(sheet.filled)) {
        const m = built.meanings.get(rowId);
        if (!m) throw new BadRequestException('The sheet does not match this paper');
        if (
          !Array.isArray(picks) ||
          picks.some((p) => !Number.isInteger(p) || p < 0 || p >= m.values.length)
        ) {
          throw new BadRequestException('The sheet does not match this paper');
        }
      }
      for (const m of marksFromSheet(built.questions, built.meanings, sheet.filled)) {
        entries.push({ enrollmentId: sheet.enrollmentId, ...m });
      }
    }
    return this.questionScores.save(tenantId, id, { entries });
  }
}
