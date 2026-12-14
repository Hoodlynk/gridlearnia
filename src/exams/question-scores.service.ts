import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PaperAnalysisQueryDto, SaveQuestionScoresDto } from './dto/results.dto';
import { itemAnalysis } from './results-analysis';

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Marks per question for assessments set from a paper. Each student's total on
 * the assessment is kept equal to the sum of their question marks, and the
 * marks feed item analysis of the paper.
 */
@Injectable()
export class QuestionScoresService {
  constructor(private readonly prisma: PrismaService) {}

  async sheet(tenantId: string, assessmentId: string) {
    const assessment = await this.assessment(tenantId, assessmentId);
    const questions = await this.paperQuestions(assessment.examPaperId);
    const enrollments = await this.prisma.enrollment.findMany({
      where: { tenantId, classId: assessment.classId, status: 'ENROLLED' },
      select: {
        id: true,
        student: { select: { admissionNumber: true, firstName: true, lastName: true } },
      },
      orderBy: [{ rollNumber: 'asc' }, { student: { lastName: 'asc' } }],
    });
    const [marks, totals] = await Promise.all([
      this.prisma.questionScore.findMany({
        where: { assessmentId },
        select: { enrollmentId: true, questionId: true, score: true },
      }),
      this.prisma.assessmentScore.findMany({
        where: { assessmentId },
        select: { enrollmentId: true, score: true },
      }),
    ]);
    const totalOf = new Map(totals.map((t) => [t.enrollmentId, Number(t.score)]));
    const marksOf = new Map<string, Record<string, number>>();
    for (const m of marks) {
      const row = marksOf.get(m.enrollmentId) ?? {};
      row[m.questionId] = Number(m.score);
      marksOf.set(m.enrollmentId, row);
    }

    return {
      assessment: {
        id: assessment.id,
        name: assessment.name,
        maxScore: Number(assessment.maxScore),
        paperId: assessment.examPaperId,
        subject: assessment.subject,
        class: assessment.class,
      },
      outOf: round2(questions.reduce((t, q) => t + q.marks, 0)),
      questions,
      students: enrollments.map((e) => ({
        enrollmentId: e.id,
        admissionNumber: e.student.admissionNumber,
        name: `${e.student.firstName} ${e.student.lastName}`,
        total: totalOf.get(e.id) ?? null,
        marks: marksOf.get(e.id) ?? {},
      })),
    };
  }

  async save(tenantId: string, assessmentId: string, dto: SaveQuestionScoresDto) {
    const assessment = await this.assessment(tenantId, assessmentId);
    const questions = await this.paperQuestions(assessment.examPaperId);
    const maxOf = new Map(questions.map((q) => [q.id, q]));

    const enrollmentIds = [...new Set(dto.entries.map((e) => e.enrollmentId))];
    const valid = await this.prisma.enrollment.findMany({
      where: { tenantId, classId: assessment.classId, id: { in: enrollmentIds } },
      select: { id: true },
    });
    if (valid.length !== enrollmentIds.length) {
      throw new BadRequestException('One or more students are not in this class');
    }
    for (const e of dto.entries) {
      const q = maxOf.get(e.questionId);
      if (!q) throw new BadRequestException('A question is not on this paper');
      if (e.score != null && e.score > q.marks) {
        throw new BadRequestException(`Question ${q.number} is out of ${q.marks}`);
      }
    }

    // Each affected student's marks once these are saved, to check and store the total.
    const existing = await this.prisma.questionScore.findMany({
      where: { assessmentId, enrollmentId: { in: enrollmentIds } },
      select: { enrollmentId: true, questionId: true, score: true },
    });
    const after = new Map<string, Map<string, number>>();
    for (const m of existing) {
      if (!maxOf.has(m.questionId)) continue;
      const row = after.get(m.enrollmentId) ?? new Map<string, number>();
      row.set(m.questionId, Number(m.score));
      after.set(m.enrollmentId, row);
    }
    for (const e of dto.entries) {
      const row = after.get(e.enrollmentId) ?? new Map<string, number>();
      if (e.score == null) row.delete(e.questionId);
      else row.set(e.questionId, e.score);
      after.set(e.enrollmentId, row);
    }
    const maxScore = Number(assessment.maxScore);
    for (const row of after.values()) {
      const total = round2([...row.values()].reduce((a, b) => a + b, 0));
      if (total > maxScore) {
        throw new BadRequestException(
          `A total of ${total} is more than the assessment's ${maxScore} marks. The paper has changed since it was set; raise the assessment's maximum first.`,
        );
      }
    }

    const writes: Prisma.PrismaPromise<unknown>[] = dto.entries.map((e) => {
      const where = {
        assessmentId_enrollmentId_questionId: {
          assessmentId,
          enrollmentId: e.enrollmentId,
          questionId: e.questionId,
        },
      };
      return e.score == null
        ? this.prisma.questionScore.deleteMany({
            where: { assessmentId, enrollmentId: e.enrollmentId, questionId: e.questionId },
          })
        : this.prisma.questionScore.upsert({
            where,
            create: {
              tenantId,
              assessmentId,
              enrollmentId: e.enrollmentId,
              questionId: e.questionId,
              score: e.score,
            },
            update: { score: e.score },
          });
    });
    // Totals follow the question marks; a student with none left keeps any total typed directly.
    for (const [enrollmentId, row] of after) {
      if (row.size === 0) continue;
      const total = round2([...row.values()].reduce((a, b) => a + b, 0));
      writes.push(
        this.prisma.assessmentScore.upsert({
          where: { assessmentId_enrollmentId: { assessmentId, enrollmentId }, tenantId },
          create: { tenantId, assessmentId, enrollmentId, score: total },
          update: { score: total },
        }),
      );
    }
    await this.prisma.$transaction(writes);
    return this.sheet(tenantId, assessmentId);
  }

  /** Item analysis of a paper across every class that sat it (or one series or class). */
  async paperAnalysis(tenantId: string, paperId: string, q: PaperAnalysisQueryDto) {
    const paper = await this.prisma.examPaper.findFirst({
      where: { id: paperId, tenantId, deletedAt: null },
      select: { id: true, title: true, subject: { select: { id: true, name: true } } },
    });
    if (!paper) throw new NotFoundException('Paper not found');
    const questions = await this.paperQuestions(paperId);
    const assessments = await this.prisma.assessment.findMany({
      where: {
        tenantId,
        examPaperId: paperId,
        deletedAt: null,
        ...(q.seriesId ? { seriesId: q.seriesId } : {}),
        ...(q.classId ? { classId: q.classId } : {}),
      },
      select: {
        id: true,
        name: true,
        class: { select: { id: true, name: true, grade: { select: { name: true } } } },
      },
    });
    const marks = await this.prisma.questionScore.findMany({
      where: { assessmentId: { in: assessments.map((a) => a.id) } },
      select: { assessmentId: true, enrollmentId: true, questionId: true, score: true },
    });
    const onPaper = new Set(questions.map((x) => x.id));
    const byStudent = new Map<string, Map<string, number>>();
    for (const m of marks) {
      if (!onPaper.has(m.questionId)) continue;
      const key = `${m.assessmentId}:${m.enrollmentId}`;
      const row = byStudent.get(key) ?? new Map<string, number>();
      row.set(m.questionId, Number(m.score));
      byStudent.set(key, row);
    }
    const analysis = itemAnalysis({ questions, students: [...byStudent.values()] });
    const about = new Map(questions.map((x) => [x.id, x]));
    return {
      paper,
      classes: assessments.map((a) => ({
        assessmentId: a.id,
        name: `${a.class.grade.name} ${a.class.name}`,
      })),
      ...analysis,
      items: analysis.items.map((i) => {
        const x = about.get(i.questionId)!;
        return { ...i, type: x.type, topic: x.topic, text: x.text, difficulty: x.difficulty };
      }),
    };
  }

  // ----- helpers -----

  private async assessment(tenantId: string, id: string) {
    const assessment = await this.prisma.assessment.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: {
        id: true,
        name: true,
        classId: true,
        maxScore: true,
        examPaperId: true,
        subject: { select: { id: true, name: true } },
        class: { select: { id: true, name: true, grade: { select: { name: true } } } },
      },
    });
    if (!assessment) throw new NotFoundException('Assessment not found');
    if (!assessment.examPaperId) {
      throw new BadRequestException('Marks per question need an assessment set from a paper');
    }
    return assessment as typeof assessment & { examPaperId: string };
  }

  /** The paper's questions numbered as on version A: section by section, in order. */
  private async paperQuestions(paperId: string) {
    const paper = await this.prisma.examPaper.findUnique({
      where: { id: paperId },
      select: {
        sections: true,
        items: {
          select: {
            questionId: true,
            sectionId: true,
            position: true,
            marks: true,
            question: {
              select: { marks: true, type: true, topic: true, difficulty: true, content: true },
            },
          },
        },
      },
    });
    if (!paper) throw new NotFoundException('Paper not found');
    const order = (Array.isArray(paper.sections) ? (paper.sections as { id: string }[]) : []).map(
      (s) => s.id,
    );
    return [...paper.items]
      .sort(
        (a, b) =>
          order.indexOf(a.sectionId) - order.indexOf(b.sectionId) || a.position - b.position,
      )
      .map((item, i) => {
        const content = item.question.content as { stem?: unknown };
        const stem = typeof content?.stem === 'string' ? content.stem : '';
        return {
          id: item.questionId,
          number: i + 1,
          sectionId: item.sectionId,
          marks: Number(item.marks ?? item.question.marks),
          type: item.question.type,
          topic: item.question.topic,
          difficulty: item.question.difficulty,
          text: stem.length > 120 ? `${stem.slice(0, 117)}…` : stem,
        };
      });
  }
}
