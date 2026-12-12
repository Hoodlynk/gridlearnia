import { EnrollmentStatus, ImportEntity, ImportMode } from '@prisma/client';
import { FieldReader } from './fields';
import { STUDENT_REF_ALIASES, resolveStudentId } from './student-ref';
import {
  CommitResult,
  Db,
  EntityImporter,
  ImportContext,
  ValidationResult,
} from './types';

const STATUS_LOOKUP: Record<string, EnrollmentStatus> = {
  enrolled: EnrollmentStatus.ENROLLED,
  active: EnrollmentStatus.ENROLLED,
  current: EnrollmentStatus.ENROLLED,
  completed: EnrollmentStatus.COMPLETED,
  promoted: EnrollmentStatus.COMPLETED,
  transferred: EnrollmentStatus.TRANSFERRED,
  withdrawn: EnrollmentStatus.WITHDRAWN,
  left: EnrollmentStatus.WITHDRAWN,
};

/**
 * Places each student in a class for the job's academic year. Results cannot be
 * imported without this: AssessmentScore hangs off the enrollment, not the
 * student, because that is what fixes which class a mark was earned in.
 */
export const enrollmentsImporter: EntityImporter = {
  entity: ImportEntity.ENROLLMENTS,
  label: 'Enrollments',
  description:
    'Places students in classes for one academic year. Required before results can be imported.',
  requires: { academicYear: true },
  columns: [
    { name: 'admissionNumber', aliases: STUDENT_REF_ALIASES.admissionNumber, required: true, description: 'Or use studentExternalId', example: 'ADM-2026-001' },
    { name: 'studentExternalId', aliases: STUDENT_REF_ALIASES.externalId, description: 'The id in your old system', example: '48213' },
    { name: 'class', aliases: ['className', 'class name', 'stream', 'form', 'grade'], required: true, description: 'Must already exist for this academic year', example: 'Grade 4 East' },
    { name: 'rollNumber', aliases: ['roll no', 'roll number', 'class number'], description: 'Position in the class', example: '17' },
    { name: 'status', description: 'enrolled, completed, transferred, withdrawn', example: 'enrolled' },
    { name: 'enrolledOn', aliases: ['enrolled on', 'date enrolled'], description: 'YYYY-MM-DD or DD/MM/YYYY', example: '2026-01-06' },
  ],

  async validate(
    db: Db,
    ctx: ImportContext,
    raw: Record<string, string>,
  ): Promise<ValidationResult> {
    const f = new FieldReader(raw);

    const studentId = await resolveStudentId(db, ctx, f);
    const className = f.required('class', [
      'class',
      'className',
      'class name',
      'stream',
      'form',
      'grade',
    ]);
    const rollNumber = f.optional(['rollNumber', 'roll no', 'roll number', 'class number']);
    const enrolledOn = f.date('enrolledOn', ['enrolledOn', 'enrolled on', 'date enrolled']);
    const status = f.enum('status', ['status'], STATUS_LOOKUP, {
      fallback: EnrollmentStatus.ENROLLED,
    });

    if (!f.ok) return { errors: f.errors };

    // Classes are per-year, so the same name in a different year is a
    // different row — scope the lookup to the job's year.
    const klass = await db.class.findFirst({
      where: {
        tenantId: ctx.tenantId,
        deletedAt: null,
        academicYearId: ctx.academicYearId!,
        name: { equals: className!, mode: 'insensitive' },
      },
      select: { id: true, campusId: true },
    });
    if (!klass) {
      f.fail(
        'class',
        `no class named "${className}" exists in this academic year — create it in Academics first`,
      );
      return { errors: f.errors };
    }

    const existing = await db.enrollment.findFirst({
      where: {
        tenantId: ctx.tenantId,
        studentId: studentId!,
        academicYearId: ctx.academicYearId!,
      },
      select: { id: true },
    });

    return {
      errors: [],
      matchedId: existing?.id,
      normalized: {
        studentId,
        classId: klass.id,
        // campusId follows the class, never the file — the same rule the
        // native enrollment endpoint applies.
        campusId: klass.campusId,
        rollNumber: rollNumber ?? null,
        status,
        enrolledOn: enrolledOn ?? null,
      },
    };
  },

  async commit(
    db: Db,
    ctx: ImportContext,
    n: Record<string, unknown>,
    matchedId?: string,
  ): Promise<CommitResult> {
    const data = {
      classId: n.classId as string,
      campusId: n.campusId as string,
      rollNumber: n.rollNumber as string | null,
      status: n.status as EnrollmentStatus,
      ...(n.enrolledOn ? { enrolledOn: n.enrolledOn as Date } : {}),
    };

    if (matchedId) {
      if (ctx.mode === ImportMode.CREATE_ONLY) {
        return { targetId: matchedId, skipped: true };
      }
      const updated = await db.enrollment.update({
        where: { id: matchedId, tenantId: ctx.tenantId },
        data,
        select: { id: true },
      });
      return { targetId: updated.id };
    }

    const created = await db.enrollment.create({
      data: {
        ...data,
        tenantId: ctx.tenantId,
        studentId: n.studentId as string,
        academicYearId: ctx.academicYearId!,
      },
      select: { id: true },
    });
    return { targetId: created.id };
  },
};
