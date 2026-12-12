import { ImportEntity, ImportMode, Prisma } from '@prisma/client';
import { money } from '../../finance/money';
import { FieldReader } from './fields';
import {
  STUDENT_REF_ALIASES,
  resolveEnrollment,
  resolveStudentId,
} from './student-ref';
import {
  CommitResult,
  Db,
  EntityImporter,
  ImportContext,
  ValidationResult,
} from './types';

/**
 * Historical exam results.
 *
 * One row is one student's mark in one subject for one named assessment. The
 * Assessment itself (class + subject + year + term + name) is found-or-created
 * on commit, so a file of 400 marks across 8 subjects produces 8 assessments
 * and 400 scores without the school pre-creating anything.
 *
 * The class is never read from the file — it comes from the student's
 * enrollment for the job's year, which is the only source that cannot
 * disagree with the roster.
 */
export const resultsImporter: EntityImporter = {
  entity: ImportEntity.ASSESSMENT_RESULTS,
  label: 'Results',
  description:
    'Exam and test marks. One row per student per subject. Assessments are created automatically from the assessment name.',
  requires: { academicYear: true },
  columns: [
    { name: 'admissionNumber', aliases: STUDENT_REF_ALIASES.admissionNumber, required: true, description: 'Or use studentExternalId', example: 'ADM-2026-001' },
    { name: 'studentExternalId', aliases: STUDENT_REF_ALIASES.externalId, description: 'The id in your old system', example: '48213' },
    { name: 'subject', aliases: ['subject name', 'subject code', 'subjectCode'], required: true, description: 'Matched on the subject code or name', example: 'MATH' },
    { name: 'assessment', aliases: ['assessment name', 'exam', 'exam name', 'test'], required: true, description: 'Marks sharing this name become one assessment', example: 'Mid-Term Exam' },
    { name: 'score', aliases: ['marks', 'mark', 'result'], required: true, description: 'The raw score', example: '78' },
    { name: 'maxScore', aliases: ['out of', 'outOf', 'total marks', 'max'], description: 'Defaults to 100', example: '100' },
    { name: 'date', aliases: ['exam date', 'assessment date'], description: 'YYYY-MM-DD or DD/MM/YYYY', example: '2026-03-14' },
    { name: 'remark', aliases: ['comment', 'teacher remark'], description: '', example: 'Good improvement' },
  ],

  async validate(
    db: Db,
    ctx: ImportContext,
    raw: Record<string, string>,
  ): Promise<ValidationResult> {
    const f = new FieldReader(raw);

    const studentId = await resolveStudentId(db, ctx, f);
    const subjectRef = f.required('subject', ['subject', 'subject name', 'subject code', 'subjectCode']);
    const assessmentName = f.required('assessment', ['assessment', 'assessment name', 'exam', 'exam name', 'test']);
    const score = f.money('score', ['score', 'marks', 'mark', 'result'], { required: true });
    const maxScore = f.money('maxScore', ['maxScore', 'out of', 'outOf', 'total marks', 'max']);
    const date = f.date('date', ['date', 'exam date', 'assessment date']);
    const remark = f.optional(['remark', 'comment', 'teacher remark']);

    if (!f.ok || !studentId) return { errors: f.errors };

    const enrollment = await resolveEnrollment(db, ctx, f, studentId);
    if (!enrollment) return { errors: f.errors };

    const subject = await db.subject.findFirst({
      where: {
        // Subjects are either tenant-owned or shared system templates.
        OR: [{ tenantId: ctx.tenantId }, { tenantId: null }],
        AND: [
          {
            OR: [
              { code: { equals: subjectRef!, mode: 'insensitive' } },
              { name: { equals: subjectRef!, mode: 'insensitive' } },
            ],
          },
        ],
      },
      select: { id: true },
    });
    if (!subject) {
      f.fail('subject', `no subject matches "${subjectRef}" by code or name`);
      return { errors: f.errors };
    }

    const denominator = maxScore ?? money(100);
    if (denominator.lessThanOrEqualTo(0)) {
      f.fail('maxScore', 'maxScore must be greater than zero');
    }
    if (score && score.greaterThan(denominator)) {
      f.fail('score', `score ${score} is above the maximum ${denominator}`);
    }
    if (!f.ok) return { errors: f.errors };

    // An existing mark for this student in this assessment is the match — a
    // re-run of the same file updates rather than doubling the score.
    const existingAssessment = await db.assessment.findFirst({
      where: {
        tenantId: ctx.tenantId,
        classId: enrollment.classId,
        subjectId: subject.id,
        academicYearId: ctx.academicYearId!,
        termId: ctx.termId ?? null,
        name: { equals: assessmentName!, mode: 'insensitive' },
        deletedAt: null,
      },
      select: { id: true },
    });

    const existingScore = existingAssessment
      ? await db.assessmentScore.findUnique({
          where: {
            assessmentId_enrollmentId: {
              assessmentId: existingAssessment.id,
              enrollmentId: enrollment.id,
            },
            tenantId: ctx.tenantId,
          },
          select: { id: true },
        })
      : null;

    return {
      errors: [],
      matchedId: existingScore?.id,
      normalized: {
        enrollmentId: enrollment.id,
        classId: enrollment.classId,
        subjectId: subject.id,
        assessmentName,
        assessmentId: existingAssessment?.id ?? null,
        maxScore: denominator.toString(),
        score: score!.toString(),
        date: date ?? null,
        remark: remark ?? null,
      },
    };
  },

  async commit(
    db: Db,
    ctx: ImportContext,
    n: Record<string, unknown>,
    matchedId?: string,
  ): Promise<CommitResult> {
    if (matchedId && ctx.mode === ImportMode.CREATE_ONLY) {
      return { targetId: matchedId, skipped: true };
    }

    // Re-resolve rather than trusting the id captured at validation time: an
    // earlier row in this same commit may have created the assessment.
    let assessmentId = n.assessmentId as string | null;
    if (!assessmentId) {
      const found = await db.assessment.findFirst({
        where: {
          tenantId: ctx.tenantId,
          classId: n.classId as string,
          subjectId: n.subjectId as string,
          academicYearId: ctx.academicYearId!,
          termId: ctx.termId ?? null,
          name: { equals: n.assessmentName as string, mode: 'insensitive' },
          deletedAt: null,
        },
        select: { id: true },
      });
      assessmentId =
        found?.id ??
        (
          await db.assessment.create({
            data: {
              tenantId: ctx.tenantId,
              classId: n.classId as string,
              subjectId: n.subjectId as string,
              academicYearId: ctx.academicYearId!,
              termId: ctx.termId ?? null,
              name: n.assessmentName as string,
              maxScore: new Prisma.Decimal(n.maxScore as string),
              date: (n.date as Date | null) ?? null,
            },
            select: { id: true },
          })
        ).id;
    }

    const score = await db.assessmentScore.upsert({
      where: {
        assessmentId_enrollmentId: {
          assessmentId,
          enrollmentId: n.enrollmentId as string,
        },
        tenantId: ctx.tenantId,
      },
      create: {
        tenantId: ctx.tenantId,
        assessmentId,
        enrollmentId: n.enrollmentId as string,
        score: new Prisma.Decimal(n.score as string),
        remark: (n.remark as string | null) ?? null,
      },
      update: {
        score: new Prisma.Decimal(n.score as string),
        remark: (n.remark as string | null) ?? null,
      },
      select: { id: true },
    });

    return { targetId: score.id };
  },
};
