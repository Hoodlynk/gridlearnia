import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ExportService } from '../export/export.service';
import { ExportFormat, ReportColumn } from '../export/report.types';
import {
  CreateSeriesDto,
  ResultsQueryDto,
  SeriesAssessmentsDto,
  UpdateSeriesDto,
} from './dto/results.dto';
import { analyseResults, ResultsAnalysis, Scheme, subjectPercentages } from './results-analysis';

const seriesSelect = {
  id: true,
  name: true,
  startDate: true,
  createdAt: true,
  academicYear: { select: { id: true, name: true } },
  term: { select: { id: true, name: true } },
} as const;

const fmt = (n: number | null | undefined, places = 1) =>
  n == null ? '' : Number.isInteger(n) ? String(n) : n.toFixed(places);
const signed = (n: number | null, places = 1) =>
  n == null ? '' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmt(Math.abs(n), places)}`;

/** Exam series (one sitting across subjects and classes) and their results. */
@Injectable()
export class SeriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly exports: ExportService,
  ) {}

  async list(tenantId: string, academicYearId?: string) {
    const series = await this.prisma.examSeries.findMany({
      where: { tenantId, deletedAt: null, ...(academicYearId ? { academicYearId } : {}) },
      select: seriesSelect,
      orderBy: [{ startDate: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
    });
    const assessments = await this.prisma.assessment.findMany({
      where: { tenantId, deletedAt: null, seriesId: { in: series.map((s) => s.id) } },
      select: {
        seriesId: true,
        subjectId: true,
        classId: true,
        class: { select: { grade: { select: { id: true, name: true } } } },
        _count: { select: { scores: true } },
      },
    });
    return series.map((s) => {
      const mine = assessments.filter((a) => a.seriesId === s.id);
      const levels = new Map(mine.map((a) => [a.class.grade.id, a.class.grade]));
      return {
        ...s,
        assessmentCount: mine.length,
        classCount: new Set(mine.map((a) => a.classId)).size,
        subjectCount: new Set(mine.map((a) => a.subjectId)).size,
        scoredCount: mine.filter((a) => a._count.scores > 0).length,
        levels: [...levels.values()].sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { numeric: true }),
        ),
      };
    });
  }

  async create(tenantId: string, dto: CreateSeriesDto) {
    const year = await this.prisma.academicYear.findFirst({
      where: { id: dto.academicYearId, tenantId },
      select: { id: true },
    });
    if (!year) throw new BadRequestException('Academic year not found for this school');
    if (dto.termId) await this.assertTerm(dto.academicYearId, dto.termId);
    const series = await this.prisma.examSeries.create({
      data: {
        tenantId,
        academicYearId: dto.academicYearId,
        termId: dto.termId ?? null,
        name: dto.name.trim(),
        startDate: dto.startDate ? new Date(dto.startDate) : null,
      },
      select: { id: true },
    });
    if (dto.assessmentIds?.length) {
      await this.setAssessments(tenantId, series.id, { add: dto.assessmentIds });
    }
    return this.one(tenantId, series.id);
  }

  async update(tenantId: string, id: string, dto: UpdateSeriesDto) {
    const series = await this.load(tenantId, id);
    if (dto.termId) await this.assertTerm(series.academicYearId, dto.termId);
    await this.prisma.examSeries.update({
      where: { id, tenantId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.termId !== undefined ? { termId: dto.termId } : {}),
        ...(dto.startDate !== undefined
          ? { startDate: dto.startDate ? new Date(dto.startDate) : null }
          : {}),
      },
    });
    return this.one(tenantId, id);
  }

  async remove(tenantId: string, id: string) {
    await this.load(tenantId, id);
    // Its assessments and their marks stay; they are just no longer grouped.
    await this.prisma.$transaction([
      this.prisma.assessment.updateMany({
        where: { tenantId, seriesId: id },
        data: { seriesId: null },
      }),
      this.prisma.examSeries.update({ where: { id, tenantId }, data: { deletedAt: new Date() } }),
    ]);
    return { id };
  }

  async setAssessments(tenantId: string, id: string, dto: SeriesAssessmentsDto) {
    const series = await this.load(tenantId, id);
    const add = [...new Set(dto.add ?? [])];
    if (add.length) {
      const found = await this.prisma.assessment.findMany({
        where: { id: { in: add }, tenantId, deletedAt: null },
        select: { id: true, academicYearId: true },
      });
      if (found.length !== add.length) throw new BadRequestException('Assessment not found');
      if (found.some((a) => a.academicYearId !== series.academicYearId)) {
        throw new BadRequestException("Assessments must be in the series' academic year");
      }
    }
    await this.prisma.$transaction([
      this.prisma.assessment.updateMany({
        where: { tenantId, id: { in: add } },
        data: { seriesId: id },
      }),
      this.prisma.assessment.updateMany({
        where: { tenantId, seriesId: id, id: { in: dto.remove ?? [] } },
        data: { seriesId: null },
      }),
    ]);
    return this.one(tenantId, id);
  }

  async assertInYear(tenantId: string, seriesId: string, academicYearId: string) {
    const series = await this.load(tenantId, seriesId);
    if (series.academicYearId !== academicYearId) {
      throw new BadRequestException('The series is in a different academic year from the class');
    }
  }

  // ── Results ──────────────────────────────────────────────────────────────

  async results(tenantId: string, id: string, q: ResultsQueryDto) {
    const { response } = await this.compute(tenantId, id, q);
    return response;
  }

  /**
   * Results plus what report cards also need: each class's subject teachers,
   * the term, and the classes at the level.
   */
  async compute(tenantId: string, id: string, q: ResultsQueryDto) {
    const series = await this.load(tenantId, id);
    const classes = await this.prisma.class.findMany({
      where: {
        tenantId,
        deletedAt: null,
        gradeId: q.gradeId,
        academicYearId: series.academicYearId,
        ...(q.classId ? { id: q.classId } : {}),
      },
      select: {
        id: true,
        name: true,
        grade: {
          select: {
            id: true,
            name: true,
            section: {
              select: {
                gradingScheme: {
                  select: {
                    name: true,
                    type: true,
                    bands: {
                      select: {
                        label: true,
                        order: true,
                        minScore: true,
                        maxScore: true,
                        points: true,
                        remark: true,
                      },
                      orderBy: { order: 'asc' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { name: 'asc' },
    });
    if (classes.length === 0) {
      throw new BadRequestException("No classes at this level in the series' academic year");
    }
    const gradingScheme = classes[0].grade.section.gradingScheme;
    const scheme: Scheme = { type: gradingScheme?.type ?? null, bands: gradingScheme?.bands ?? [] };
    const classIds = classes.map((c) => c.id);

    const assessments = await this.prisma.assessment.findMany({
      where: { tenantId, seriesId: id, deletedAt: null, classId: { in: classIds } },
      select: {
        id: true,
        name: true,
        classId: true,
        subjectId: true,
        maxScore: true,
        examPaperId: true,
        subject: { select: { id: true, code: true, name: true } },
      },
    });
    const scores = await this.prisma.assessmentScore.findMany({
      where: { assessmentId: { in: assessments.map((a) => a.id) } },
      select: { assessmentId: true, enrollmentId: true, score: true },
    });
    const enrollments = await this.prisma.enrollment.findMany({
      where: {
        tenantId,
        OR: [
          { classId: { in: classIds }, status: 'ENROLLED' },
          { id: { in: [...new Set(scores.map((s) => s.enrollmentId))] } },
        ],
      },
      select: {
        id: true,
        classId: true,
        studentId: true,
        status: true,
        student: { select: { admissionNumber: true, firstName: true, lastName: true } },
      },
    });
    const teacherRows = await this.prisma.teachingAssignment.findMany({
      where: {
        tenantId,
        classId: { in: classIds },
        subjectId: { in: [...new Set(assessments.map((a) => a.subjectId))] },
      },
      select: {
        classId: true,
        subjectId: true,
        staff: { select: { title: true, firstName: true, lastName: true } },
      },
    });

    const teachers = new Map(
      teacherRows.map((t) => [
        `${t.classId}:${t.subjectId}`,
        [t.staff.title, t.staff.firstName, t.staff.lastName].filter(Boolean).join(' '),
      ]),
    );
    const studentIds = [...new Set(enrollments.map((e) => e.studentId))];
    const compared = await this.previousSeries(tenantId, series, studentIds, q.compareTo);
    const previous = compared
      ? await this.previousPercentages(tenantId, compared.id, studentIds)
      : undefined;

    const subjects = [...new Map(assessments.map((a) => [a.subjectId, a.subject])).values()].sort(
      (a, b) => a.name.localeCompare(b.name),
    );
    const analysis = analyseResults({
      scheme,
      subjects,
      classes: classes.map((c) => ({ id: c.id, name: c.name })),
      assessments: assessments.map((a) => ({
        id: a.id,
        classId: a.classId,
        subjectId: a.subjectId,
        maxScore: Number(a.maxScore),
      })),
      students: enrollments.map((e) => ({
        enrollmentId: e.id,
        studentId: e.studentId,
        classId: e.classId,
        admissionNumber: e.student.admissionNumber,
        name: `${e.student.firstName} ${e.student.lastName}`,
      })),
      scores: scores.map((s) => ({ ...s, score: Number(s.score) })),
      previous,
      teachers,
    });

    // Marks still to come in: how many of each class's students have a score.
    const enrolledIn = (classId: string) =>
      enrollments.filter((e) => e.classId === classId && e.status === 'ENROLLED').length;
    const scoredIn = new Map<string, number>();
    for (const s of scores) scoredIn.set(s.assessmentId, (scoredIn.get(s.assessmentId) ?? 0) + 1);
    const className = new Map(classes.map((c) => [c.id, c.name]));
    const marking = assessments
      .map((a) => ({
        assessmentId: a.id,
        name: a.name,
        subject: a.subject.name,
        className: className.get(a.classId) ?? '',
        scored: scoredIn.get(a.id) ?? 0,
        students: enrolledIn(a.classId),
        examPaperId: a.examPaperId,
      }))
      .sort((a, b) => a.subject.localeCompare(b.subject) || a.className.localeCompare(b.className));

    const response = {
      series: { id: series.id, name: series.name },
      level: { id: classes[0].grade.id, name: classes[0].grade.name },
      class: q.classId ? { id: classes[0].id, name: classes[0].name } : null,
      schemeName: gradingScheme?.name ?? null,
      comparedWith: compared ? { id: compared.id, name: compared.name } : null,
      marking,
      ...analysis,
    };
    return { response, series, scheme, teachers, classes };
  }

  async exportResults(tenantId: string, id: string, q: ResultsQueryDto, format: ExportFormat) {
    const r = await this.results(tenantId, id, q);
    type Row = ResultsAnalysis['students'][number];
    const subjectCols: ReportColumn<Row>[] = r.subjects.map((s) => ({
      header: s.subject.code,
      width: 0.8,
      align: 'right',
      value: (row) => {
        const g = row.subjects[s.subject.id];
        if (!g) return '';
        return r.scheme.competency ? (g.label ?? '') : `${fmt(g.pct, 0)} ${g.label ?? ''}`.trim();
      },
    }));
    const columns: ReportColumn<Row>[] = r.scheme.ranked
      ? [
          { header: 'Pos', width: 0.5, align: 'right', value: (row) => fmt(row.position) },
          { header: 'Adm No', width: 1, value: (row) => row.admissionNumber },
          { header: 'Name', width: 2.2, value: (row) => row.name },
          ...(r.classes.length > 1
            ? [{ header: 'Class', width: 0.9, value: (row: Row) => row.className }]
            : []),
          ...subjectCols,
          { header: 'Total', width: 0.8, align: 'right', value: (row) => fmt(row.total, 0) },
          { header: 'Mean %', width: 0.8, align: 'right', value: (row) => fmt(row.mean) },
          ...(r.scheme.hasPoints
            ? [
                {
                  header: 'Points',
                  width: 0.8,
                  align: 'right' as const,
                  value: (row: Row) => fmt(row.meanPoints, 3),
                },
              ]
            : []),
          { header: 'Grade', width: 0.6, value: (row) => row.meanGrade ?? '' },
          ...(r.classes.length > 1
            ? [
                {
                  header: 'Class pos',
                  width: 0.7,
                  align: 'right' as const,
                  value: (row: Row) => fmt(row.classPosition),
                },
              ]
            : []),
          ...(r.comparedWith
            ? [
                {
                  header: 'Change',
                  width: 0.7,
                  align: 'right' as const,
                  value: (row: Row) => signed(row.change, r.scheme.hasPoints ? 3 : 1),
                },
              ]
            : []),
        ]
      : [
          { header: 'Adm No', width: 1, value: (row) => row.admissionNumber },
          { header: 'Name', width: 2.2, value: (row) => row.name },
          ...(r.classes.length > 1
            ? [{ header: 'Class', width: 0.9, value: (row: Row) => row.className }]
            : []),
          ...subjectCols,
        ];
    const scope = r.class ? `${r.level.name} ${r.class.name}` : r.level.name;
    const summary = r.scheme.ranked
      ? [
          { label: 'Candidates', value: String(r.overall.entries) },
          { label: 'Mean', value: `${fmt(r.overall.mean)}%` },
          ...(r.scheme.hasPoints
            ? [{ label: 'Mean points', value: fmt(r.overall.meanPoints, 3) }]
            : []),
          { label: 'Mean grade', value: r.overall.meanGrade ?? '' },
        ]
      : [
          { label: 'Learners', value: String(r.overall.entries) },
          {
            label: 'Meeting expectations or above',
            value: r.overall.meetingShare == null ? '' : `${fmt(r.overall.meetingShare)}%`,
          },
        ];
    return this.exports.render(tenantId, format, {
      title: `${r.series.name}: ${r.scheme.ranked ? 'merit list' : 'performance levels'}`,
      subtitle: scope + (r.comparedWith ? `, compared with ${r.comparedWith.name}` : ''),
      fileName:
        `${r.series.name}-${scope}-${r.scheme.ranked ? 'merit-list' : 'performance-levels'}`.replace(
          /\s+/g,
          '-',
        ),
      columns,
      rows: r.students,
      summary,
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private async load(tenantId: string, id: string) {
    const series = await this.prisma.examSeries.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: { ...seriesSelect, academicYearId: true },
    });
    if (!series) throw new NotFoundException('Exam series not found');
    return series;
  }

  private async one(tenantId: string, id: string) {
    const series = await this.load(tenantId, id);
    const [summary] = (await this.list(tenantId, series.academicYear.id)).filter(
      (s) => s.id === id,
    );
    return summary;
  }

  private async assertTerm(academicYearId: string, termId: string) {
    const term = await this.prisma.academicTerm.findFirst({
      where: { id: termId, academicYearId },
      select: { id: true },
    });
    if (!term) throw new BadRequestException("The term must be in the series' academic year");
  }

  /** The series to compare with: the one asked for, or the latest earlier one these students sat. */
  private async previousSeries(
    tenantId: string,
    series: { id: string; startDate: Date | null; createdAt: Date },
    studentIds: string[],
    compareTo?: string,
  ) {
    if (compareTo === 'none' || studentIds.length === 0) return null;
    if (compareTo) {
      const chosen = await this.prisma.examSeries.findFirst({
        where: { id: compareTo, tenantId, deletedAt: null },
        select: { id: true, name: true },
      });
      if (!chosen) throw new BadRequestException('The series to compare with was not found');
      return chosen;
    }
    const when = (s: { startDate: Date | null; createdAt: Date }) =>
      (s.startDate ?? s.createdAt).getTime();
    const earlier = (
      await this.prisma.examSeries.findMany({
        where: { tenantId, deletedAt: null, id: { not: series.id } },
        select: { id: true, name: true, startDate: true, createdAt: true },
      })
    )
      .filter((s) => when(s) < when(series))
      .sort((a, b) => when(b) - when(a))
      .slice(0, 6);
    for (const candidate of earlier) {
      const sat = await this.prisma.assessmentScore.count({
        where: {
          assessment: { seriesId: candidate.id, deletedAt: null },
          enrollment: { studentId: { in: studentIds } },
        },
      });
      if (sat > 0) return { id: candidate.id, name: candidate.name };
    }
    return null;
  }

  /** Subject percentages per student in an earlier series, keyed by student id. */
  private async previousPercentages(tenantId: string, seriesId: string, studentIds: string[]) {
    const assessments = await this.prisma.assessment.findMany({
      where: { tenantId, seriesId, deletedAt: null },
      select: { id: true, classId: true, subjectId: true, maxScore: true },
    });
    const scores = await this.prisma.assessmentScore.findMany({
      where: {
        assessmentId: { in: assessments.map((a) => a.id) },
        enrollment: { studentId: { in: studentIds } },
      },
      select: { assessmentId: true, score: true, enrollment: { select: { studentId: true } } },
    });
    return subjectPercentages({
      assessments: assessments.map((a) => ({ ...a, maxScore: Number(a.maxScore) })),
      scores: scores.map((s) => ({
        assessmentId: s.assessmentId,
        enrollmentId: s.enrollment.studentId,
        score: Number(s.score),
      })),
    });
  }
}
