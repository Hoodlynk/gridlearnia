import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BrandingService } from '../export/branding.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateAssessmentsFromPaperDto,
  CreatePaperDto,
  GeneratePaperDto,
  PaperSectionDto,
  SetPaperItemsDto,
  UpdatePaperDto,
} from './dto/paper.dto';
import { ExamImagesService } from './exam-images.service';
import {
  layoutPaper,
  LayoutSection,
  PaperVersion,
  pickQuestions,
  seededRandom,
} from './paper-layout';
import { PaperPdfKind, renderPaperPdf } from './paper-pdf';
import { imageIdsOf, QuestionContent } from './question-content';
import { questionSelect, QuestionsService, toQuestion } from './questions.service';

const DEFAULT_SECTIONS: PaperSectionDto[] = [
  { id: 'A', title: 'Section A', instructions: 'Answer all the questions in this section.' },
];

const paperSummarySelect = {
  id: true,
  title: true,
  paperCode: true,
  durationMinutes: true,
  status: true,
  updatedAt: true,
  subject: { select: { id: true, name: true, code: true } },
  grade: { select: { id: true, name: true } },
  items: { select: { marks: true, question: { select: { marks: true } } } },
  _count: { select: { assessments: { where: { deletedAt: null } } } },
} satisfies Prisma.ExamPaperSelect;

const paperDetailSelect = {
  id: true,
  subjectId: true,
  gradeId: true,
  title: true,
  paperCode: true,
  durationMinutes: true,
  instructions: true,
  sections: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  subject: { select: { id: true, name: true, code: true } },
  grade: { select: { id: true, name: true } },
  items: {
    select: {
      id: true,
      sectionId: true,
      position: true,
      marks: true,
      question: { select: questionSelect },
    },
    orderBy: { position: 'asc' },
  },
  assessments: {
    where: { deletedAt: null },
    select: {
      id: true,
      name: true,
      date: true,
      class: { select: { id: true, name: true, grade: { select: { name: true } } } },
    },
  },
} satisfies Prisma.ExamPaperSelect;

type Detail = Prisma.ExamPaperGetPayload<{ select: typeof paperDetailSelect }>;

/** Questions used on another paper within this window are left out of generated papers. */
const RECENT_DAYS = 365;

/**
 * Exam papers built from the question bank: sections of questions, printed
 * as a question paper and a marking scheme (in up to four shuffled versions),
 * and turned into an assessment for each class that sits them.
 */
@Injectable()
export class PapersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly questions: QuestionsService,
    private readonly images: ExamImagesService,
    private readonly branding: BrandingService,
  ) {}

  async list(tenantId: string, f: { subjectId?: string; gradeId?: string; search?: string }) {
    const rows = await this.prisma.examPaper.findMany({
      where: {
        tenantId,
        deletedAt: null,
        ...(f.subjectId ? { subjectId: f.subjectId } : {}),
        ...(f.gradeId ? { gradeId: f.gradeId } : {}),
        ...(f.search?.trim() ? { title: { contains: f.search.trim(), mode: 'insensitive' } } : {}),
      },
      select: paperSummarySelect,
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });
    return rows.map(({ items, _count, ...paper }) => ({
      ...paper,
      questionCount: items.length,
      totalMarks: items.reduce((sum, i) => sum + Number(i.marks ?? i.question.marks), 0),
      assessmentCount: _count.assessments,
    }));
  }

  async get(tenantId: string, id: string) {
    return this.present(await this.load(tenantId, id));
  }

  async create(tenantId: string, userId: string, dto: CreatePaperDto) {
    await this.questions.assertSubject(tenantId, dto.subjectId);
    if (dto.gradeId) await this.questions.assertGrade(tenantId, dto.gradeId);
    const sections = checkSections(dto.sections ?? DEFAULT_SECTIONS);
    const paper = await this.prisma.examPaper.create({
      data: {
        tenantId,
        subjectId: dto.subjectId,
        gradeId: dto.gradeId ?? null,
        title: dto.title.trim(),
        paperCode: dto.paperCode?.trim() || null,
        durationMinutes: dto.durationMinutes ?? null,
        instructions: dto.instructions?.trim() || null,
        sections: sections as unknown as Prisma.InputJsonValue,
        createdById: userId,
      },
      select: { id: true },
    });
    return this.get(tenantId, paper.id);
  }

  async update(tenantId: string, id: string, dto: UpdatePaperDto) {
    const paper = await this.load(tenantId, id);
    if (dto.gradeId) await this.questions.assertGrade(tenantId, dto.gradeId);
    let sections: PaperSectionDto[] | undefined;
    if (dto.sections) {
      sections = checkSections(dto.sections);
      const kept = new Set(sections.map((s) => s.id));
      const orphaned = paper.items.filter((i) => !kept.has(i.sectionId)).length;
      if (orphaned > 0) {
        throw new BadRequestException(
          'Move or remove the questions in a section before deleting it',
        );
      }
    }
    if (dto.status === 'READY' && paper.items.length === 0) {
      throw new BadRequestException('Add questions before marking the paper ready');
    }
    await this.prisma.examPaper.update({
      where: { id, tenantId },
      data: {
        ...(dto.gradeId !== undefined ? { gradeId: dto.gradeId || null } : {}),
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.paperCode !== undefined ? { paperCode: dto.paperCode.trim() || null } : {}),
        ...(dto.durationMinutes !== undefined
          ? { durationMinutes: dto.durationMinutes || null }
          : {}),
        ...(dto.instructions !== undefined
          ? { instructions: dto.instructions.trim() || null }
          : {}),
        ...(sections ? { sections: sections as unknown as Prisma.InputJsonValue } : {}),
        ...(dto.status ? { status: dto.status } : {}),
      },
    });
    return this.get(tenantId, id);
  }

  /** Replaces the paper's questions with this ordered list. */
  async setItems(tenantId: string, id: string, dto: SetPaperItemsDto) {
    const paper = await this.load(tenantId, id);
    const sectionIds = new Set(sectionsOf(paper).map((s) => s.id));
    const seen = new Set<string>();
    for (const item of dto.items) {
      if (!sectionIds.has(item.sectionId)) throw new BadRequestException('Unknown section');
      if (seen.has(item.questionId))
        throw new BadRequestException('A question can appear on a paper only once');
      seen.add(item.questionId);
    }
    // Questions already on the paper stay usable even if removed from the bank since.
    const onPaper = new Set(paper.items.map((i) => i.question.id));
    const newIds = [...seen].filter((q) => !onPaper.has(q));
    if (newIds.length > 0) {
      const found = await this.prisma.question.count({
        where: { tenantId, id: { in: newIds }, deletedAt: null },
      });
      if (found !== newIds.length) throw new BadRequestException('Question not found in the bank');
    }

    await this.prisma.$transaction([
      this.prisma.examPaperItem.deleteMany({ where: { paperId: id } }),
      this.prisma.examPaperItem.createMany({
        data: dto.items.map((item, position) => ({
          paperId: id,
          questionId: item.questionId,
          sectionId: item.sectionId,
          position,
          marks: item.marks ?? null,
        })),
      }),
      this.prisma.examPaper.update({ where: { id, tenantId }, data: { updatedAt: new Date() } }),
    ]);
    return this.get(tenantId, id);
  }

  /**
   * Fills sections from the bank to a blueprint: marks per section, question
   * types, topics and a difficulty mix. Sections named in the blueprint are
   * replaced; the others are left as they are.
   */
  async generate(tenantId: string, id: string, dto: GeneratePaperDto) {
    const paper = await this.load(tenantId, id);
    const sectionIds = new Set(sectionsOf(paper).map((s) => s.id));
    for (const s of dto.sections) {
      if (!sectionIds.has(s.sectionId)) throw new BadRequestException('Unknown section');
    }
    const replaced = new Set(dto.sections.map((s) => s.sectionId));
    const kept = paper.items.filter((i) => !replaced.has(i.sectionId));
    const used = new Set(kept.map((i) => i.question.id));

    const recent =
      dto.avoidRecent === false
        ? new Set<string>()
        : new Set(
            (
              await this.prisma.examPaperItem.findMany({
                where: {
                  paperId: { not: id },
                  paper: {
                    tenantId,
                    deletedAt: null,
                    updatedAt: { gte: new Date(Date.now() - RECENT_DAYS * 86_400_000) },
                  },
                },
                select: { questionId: true },
              })
            ).map((r) => r.questionId),
          );

    const bank = await this.prisma.question.findMany({
      where: {
        tenantId,
        deletedAt: null,
        subjectId: paper.subjectId,
        ...(paper.gradeId ? { OR: [{ gradeId: paper.gradeId }, { gradeId: null }] } : {}),
      },
      select: { id: true, marks: true, difficulty: true, type: true, topic: true },
    });

    const rand = seededRandom(`${id}:${Date.now()}`);
    const report: { sectionId: string; target: number; marks: number; questions: number }[] = [];
    const generated: { questionId: string; sectionId: string }[] = [];
    for (const s of dto.sections) {
      const topics = s.topics?.map((t) => t.toLowerCase());
      const fresh = (q: (typeof bank)[number]) =>
        !used.has(q.id) && (!recent.has(q.id) || dto.avoidRecent === false);
      const matches = (q: (typeof bank)[number]) =>
        (!s.types?.length || s.types.includes(q.type)) &&
        (!topics?.length || (q.topic !== null && topics.includes(q.topic.toLowerCase())));
      let candidates = bank.filter((q) => fresh(q) && matches(q));
      // A small bank: reuse recent questions rather than come up short.
      if (candidates.reduce((sum, q) => sum + Number(q.marks), 0) < s.marks) {
        candidates = bank.filter((q) => !used.has(q.id) && matches(q));
      }
      const picked = pickQuestions(
        candidates.map((q) => ({ id: q.id, marks: Number(q.marks), difficulty: q.difficulty })),
        s.marks,
        s.difficulty,
        rand,
      );
      picked.ids.forEach((qid) => used.add(qid));
      generated.push(...picked.ids.map((questionId) => ({ questionId, sectionId: s.sectionId })));
      report.push({
        sectionId: s.sectionId,
        target: s.marks,
        marks: picked.marks,
        questions: picked.ids.length,
      });
    }

    // Keep the paper's section order: kept items and generated ones, section by section.
    const order = sectionsOf(paper).map((s) => s.id);
    const items = order.flatMap((sectionId) => [
      ...kept
        .filter((i) => i.sectionId === sectionId)
        .map((i) => ({
          questionId: i.question.id,
          sectionId,
          marks: i.marks === null ? undefined : Number(i.marks),
        })),
      ...generated.filter((g) => g.sectionId === sectionId),
    ]);
    const updated = await this.setItems(tenantId, id, { items });
    return { paper: updated, report };
  }

  async duplicate(tenantId: string, userId: string, id: string) {
    const paper = await this.load(tenantId, id);
    const copy = await this.prisma.examPaper.create({
      data: {
        tenantId,
        subjectId: paper.subjectId,
        gradeId: paper.gradeId,
        title: `${paper.title} (copy)`.slice(0, 150),
        paperCode: paper.paperCode,
        durationMinutes: paper.durationMinutes,
        instructions: paper.instructions,
        sections: paper.sections as Prisma.InputJsonValue,
        createdById: userId,
        items: {
          create: paper.items.map((i) => ({
            questionId: i.question.id,
            sectionId: i.sectionId,
            position: i.position,
            marks: i.marks,
          })),
        },
      },
      select: { id: true },
    });
    return this.get(tenantId, copy.id);
  }

  async remove(tenantId: string, id: string) {
    const { count } = await this.prisma.examPaper.updateMany({
      where: { id, tenantId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (count === 0) throw new NotFoundException('Paper not found');
    return { id };
  }

  /** One assessment per class, out of the paper's total, ready for marks. */
  async createAssessments(tenantId: string, id: string, dto: CreateAssessmentsFromPaperDto) {
    const paper = this.present(await this.load(tenantId, id));
    if (paper.totalMarks <= 0) throw new BadRequestException('Add questions to the paper first');
    const classes = await this.prisma.class.findMany({
      where: { id: { in: dto.classIds }, tenantId, deletedAt: null },
      select: { id: true, academicYearId: true },
    });
    if (classes.length !== new Set(dto.classIds).size) {
      throw new BadRequestException('Class not found for this school');
    }
    if (dto.termId) {
      const years = new Set(classes.map((c) => c.academicYearId));
      const term = await this.prisma.academicTerm.findFirst({
        where: { id: dto.termId, academicYearId: { in: [...years] } },
        select: { academicYearId: true },
      });
      if (!term || years.size > 1) {
        throw new BadRequestException('The term must belong to the academic year of every class');
      }
    }
    // A series fixes the year, and its term is used when none is given.
    let seriesTermId: string | null = null;
    if (dto.seriesId) {
      const series = await this.prisma.examSeries.findFirst({
        where: { id: dto.seriesId, tenantId, deletedAt: null },
        select: { academicYearId: true, termId: true },
      });
      if (!series || classes.some((c) => c.academicYearId !== series.academicYearId)) {
        throw new BadRequestException("Every class must be in the exam series' academic year");
      }
      seriesTermId = series.termId;
    }
    const existing = await this.prisma.assessment.findMany({
      where: { tenantId, examPaperId: id, classId: { in: dto.classIds }, deletedAt: null },
      select: { classId: true },
    });
    const already = new Set(existing.map((a) => a.classId));
    const toCreate = classes.filter((c) => !already.has(c.id));
    await this.prisma.assessment.createMany({
      data: toCreate.map((c) => ({
        tenantId,
        classId: c.id,
        subjectId: paper.subject.id,
        academicYearId: c.academicYearId,
        termId: dto.termId ?? seriesTermId,
        seriesId: dto.seriesId ?? null,
        examPaperId: id,
        name: (dto.name?.trim() || paper.title).slice(0, 100),
        maxScore: paper.totalMarks,
        date: dto.date ? new Date(dto.date) : null,
      })),
    });
    if (paper.status === 'DRAFT') {
      await this.prisma.examPaper.update({ where: { id, tenantId }, data: { status: 'READY' } });
    }
    return { created: toCreate.length, skipped: already.size, paper: await this.get(tenantId, id) };
  }

  async pdf(tenantId: string, id: string, kind: PaperPdfKind, version: PaperVersion) {
    const raw = await this.load(tenantId, id);
    const paper = this.present(raw);
    if (paper.items.length === 0) throw new BadRequestException('Add questions to the paper first');

    const layout = layoutPaper(
      id,
      paper.sections,
      paper.items.map((i) => ({
        questionId: i.question.id,
        sectionId: i.sectionId,
        marks: i.marks,
        type: i.question.type,
        content: i.question.content,
      })),
      version,
    );
    const imageIds = [...new Set(paper.items.flatMap((i) => imageIdsOf(i.question.content)))];
    const [brand, images] = await Promise.all([
      this.branding.forTenant(tenantId),
      this.images.bytes(tenantId, imageIds),
    ]);
    const buffer = await renderPaperPdf({
      schoolName: brand.schoolName,
      logo: brand.logo,
      title: paper.title,
      subject: paper.subject.name,
      level: paper.grade?.name,
      paperCode: paper.paperCode,
      durationMinutes: paper.durationMinutes,
      instructions: (paper.instructions ?? '')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean),
      sections: layout,
      images,
      kind,
      version,
      showVersion: version !== 'A',
    });
    const base = `${paper.subject.name} ${paper.title}`
      .replace(/[^\w\- ]+/g, '')
      .trim()
      .replace(/\s+/g, '-');
    const suffix = `${kind === 'scheme' ? '-marking-scheme' : ''}${version !== 'A' ? `-version-${version}` : ''}`;
    return { buffer, fileName: `${base}${suffix}.pdf`, contentType: 'application/pdf' };
  }

  private async load(tenantId: string, id: string): Promise<Detail> {
    const paper = await this.prisma.examPaper.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: paperDetailSelect,
    });
    if (!paper) throw new NotFoundException('Paper not found');
    return paper;
  }

  private present(paper: Detail) {
    const items = paper.items.map((i) => {
      const question = toQuestion(i.question);
      return {
        id: i.id,
        sectionId: i.sectionId,
        position: i.position,
        marks: i.marks === null ? question.marks : Number(i.marks),
        marksOverridden: i.marks !== null,
        question,
      };
    });
    const sections = sectionsOf(paper).map((s) => ({
      ...s,
      marks: items.filter((i) => i.sectionId === s.id).reduce((sum, i) => sum + i.marks, 0),
    }));
    return {
      ...paper,
      sections,
      items,
      totalMarks: items.reduce((sum, i) => sum + i.marks, 0),
      byDifficulty: tally(items, (i) => i.question.difficulty),
      byTopic: tally(items, (i) => i.question.topic ?? 'No topic'),
    };
  }
}

function sectionsOf(paper: { sections: Prisma.JsonValue }): LayoutSection[] {
  return Array.isArray(paper.sections) ? (paper.sections as unknown as LayoutSection[]) : [];
}

function checkSections(sections: PaperSectionDto[]): PaperSectionDto[] {
  const ids = new Set<string>();
  return sections.map((s) => {
    if (ids.has(s.id)) throw new BadRequestException('Each section needs its own id');
    ids.add(s.id);
    return {
      id: s.id,
      title: s.title.trim(),
      ...(s.instructions?.trim() ? { instructions: s.instructions.trim() } : {}),
    };
  });
}

/** Marks per key, e.g. per difficulty: how the paper is balanced. */
function tally<T extends { marks: number }>(items: T[], key: (item: T) => string) {
  const out: Record<string, number> = {};
  for (const item of items) out[key(item)] = (out[key(item)] ?? 0) + item.marks;
  return out;
}

export type { QuestionContent };
