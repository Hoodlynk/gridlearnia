import { FieldReader } from './fields';
import { Db, ImportContext } from './types';

/** Header spellings that identify a student on a non-roster file. */
export const STUDENT_REF_ALIASES = {
  admissionNumber: [
    'admissionNumber',
    'admission_no',
    'adm no',
    'admno',
    'admission number',
    'reg no',
  ],
  externalId: [
    'studentExternalId',
    'student_external_id',
    'externalId',
    'external_id',
    'old id',
    'legacy id',
    'student id',
  ],
};

/**
 * Resolve the student a results/invoice/payment row belongs to.
 *
 * External id is tried first and admission number second — the same order the
 * roster importer matches in, so a school that migrated with external ids can
 * hand us a results file keyed only by their old ids and it still lands.
 * Failing to resolve is a row error, never a silent skip: an unmatched result
 * would otherwise vanish without the school ever knowing.
 */
export const resolveStudentId = async (
  db: Db,
  ctx: ImportContext,
  f: FieldReader,
): Promise<string | undefined> => {
  const found = f.eitherOf('student', [
    { name: 'admissionNumber', aliases: STUDENT_REF_ALIASES.admissionNumber },
    { name: 'studentExternalId', aliases: STUDENT_REF_ALIASES.externalId },
  ]);
  if (!f.ok) return undefined;

  const { admissionNumber, studentExternalId } = found;

  const student = await db.student.findFirst({
    where: {
      tenantId: ctx.tenantId,
      deletedAt: null,
      OR: [
        ...(studentExternalId ? [{ externalId: studentExternalId }] : []),
        ...(admissionNumber ? [{ admissionNumber }] : []),
      ],
    },
    select: { id: true },
  });

  if (!student) {
    f.fail(
      'student',
      `no student matches ${
        studentExternalId
          ? `external id "${studentExternalId}"`
          : `admission number "${admissionNumber}"`
      } — import the students file first`,
    );
    return undefined;
  }
  return student.id;
};

/** The student's enrollment for the job's academic year, which fixes the class. */
export const resolveEnrollment = async (
  db: Db,
  ctx: ImportContext,
  f: FieldReader,
  studentId: string,
) => {
  const enrollment = await db.enrollment.findFirst({
    where: {
      tenantId: ctx.tenantId,
      studentId,
      academicYearId: ctx.academicYearId!,
    },
    select: { id: true, classId: true },
  });
  if (!enrollment) {
    f.fail(
      'student',
      'the student has no enrollment for this academic year — import enrollments first',
    );
    return undefined;
  }
  return enrollment;
};
