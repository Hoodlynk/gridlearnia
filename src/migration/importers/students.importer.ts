import { ImportEntity, ImportMode, StudentStatus } from '@prisma/client';
import { FieldReader, GENDER_LOOKUP } from './fields';
import {
  CommitResult,
  Db,
  EntityImporter,
  ImportContext,
  ValidationResult,
} from './types';

const STATUS_LOOKUP: Record<string, StudentStatus> = {
  active: StudentStatus.ACTIVE,
  enrolled: StudentStatus.ACTIVE,
  current: StudentStatus.ACTIVE,
  inactive: StudentStatus.INACTIVE,
  suspended: StudentStatus.INACTIVE,
  graduated: StudentStatus.GRADUATED,
  alumni: StudentStatus.GRADUATED,
  completed: StudentStatus.GRADUATED,
  transferred: StudentStatus.TRANSFERRED,
  withdrawn: StudentStatus.WITHDRAWN,
  left: StudentStatus.WITHDRAWN,
  dropped: StudentStatus.WITHDRAWN,
};

/**
 * The roster. This is always the first file a school imports, because every
 * later entity (results, invoices, payments) resolves its student by the
 * admission number or external id this importer lands.
 */
export const studentsImporter: EntityImporter = {
  entity: ImportEntity.STUDENTS,
  label: 'Students',
  description:
    'The student roster. Import this first — results, invoices and payments all resolve their student against it.',
  columns: [
    {
      name: 'admissionNumber',
      aliases: ['admission_no', 'adm no', 'admno', 'admission number', 'reg no'],
      required: true,
      description: 'Unique within the school',
      example: 'ADM-2026-001',
    },
    {
      name: 'externalId',
      aliases: ['external_id', 'old id', 'legacy id', 'source id', 'student id'],
      description:
        "The student's id in the system you are migrating from. Strongly recommended — it is what lets later files match without admission numbers.",
      example: '48213',
    },
    { name: 'firstName', aliases: ['first name', 'given name'], required: true, description: '', example: 'Jane' },
    { name: 'middleName', aliases: ['middle name', 'other names'], description: '', example: 'Wanjiru' },
    { name: 'lastName', aliases: ['last name', 'surname', 'family name'], required: true, description: '', example: 'Otieno' },
    { name: 'gender', description: 'M / F / Male / Female / Other', example: 'F' },
    { name: 'dateOfBirth', aliases: ['dob', 'date of birth', 'birth date'], description: 'YYYY-MM-DD or DD/MM/YYYY', example: '2014-03-22' },
    { name: 'status', description: 'active, inactive, suspended, graduated, transferred', example: 'active' },
    { name: 'email', description: '', example: 'jane.otieno@example.com' },
    { name: 'phone', description: '', example: '+254712345678' },
    { name: 'address', description: '', example: 'PO Box 123, Nairobi' },
    { name: 'admittedOn', aliases: ['admitted on', 'admission date', 'date admitted'], description: 'YYYY-MM-DD or DD/MM/YYYY', example: '2020-01-06' },
  ],

  async validate(
    db: Db,
    ctx: ImportContext,
    raw: Record<string, string>,
  ): Promise<ValidationResult> {
    const f = new FieldReader(raw);

    const admissionNumber = f.required('admissionNumber', [
      'admissionNumber',
      'admission_no',
      'adm no',
      'admno',
      'admission number',
      'reg no',
    ]);
    const externalId = f.optional([
      'externalId',
      'external_id',
      'old id',
      'legacy id',
      'source id',
      'student id',
    ]);
    const firstName = f.required('firstName', ['firstName', 'first name', 'given name']);
    const lastName = f.required('lastName', ['lastName', 'last name', 'surname', 'family name']);
    const middleName = f.optional(['middleName', 'middle name', 'other names']);
    const gender = f.enum('gender', ['gender', 'sex'], GENDER_LOOKUP);
    const dateOfBirth = f.date('dateOfBirth', ['dateOfBirth', 'dob', 'date of birth', 'birth date']);
    const admittedOn = f.date('admittedOn', ['admittedOn', 'admitted on', 'admission date', 'date admitted']);
    const status = f.enum('status', ['status'], STATUS_LOOKUP, {
      fallback: StudentStatus.ACTIVE,
    });
    const email = f.email('email', ['email', 'e-mail', 'email address']);
    const phone = f.optional(['phone', 'mobile', 'telephone', 'phone number']);
    const address = f.optional(['address', 'postal address', 'residence']);

    if (!f.ok) return { errors: f.errors };

    // Match on external id first: it is stable across the school renumbering
    // admissions, which is exactly what a migration tends to trigger.
    const existing = await db.student.findFirst({
      where: {
        tenantId: ctx.tenantId,
        deletedAt: null,
        OR: [
          ...(externalId ? [{ externalId }] : []),
          { admissionNumber: admissionNumber! },
        ],
      },
      select: { id: true },
    });

    return {
      errors: [],
      matchedId: existing?.id,
      normalized: {
        admissionNumber,
        externalId: externalId ?? null,
        firstName,
        middleName: middleName ?? null,
        lastName,
        gender: gender ?? null,
        dateOfBirth: dateOfBirth ?? null,
        admittedOn: admittedOn ?? null,
        status,
        email: email ?? null,
        phone: phone ?? null,
        address: address ?? null,
      },
    };
  },

  async commit(
    db: Db,
    ctx: ImportContext,
    n: Record<string, unknown>,
    matchedId?: string,
  ): Promise<CommitResult> {
    if (matchedId) {
      if (ctx.mode === ImportMode.CREATE_ONLY) {
        return { targetId: matchedId, skipped: true };
      }
      const updated = await db.student.update({
        where: { id: matchedId, tenantId: ctx.tenantId },
        data: {
          ...(n as Record<string, unknown>),
          sourceSystem: ctx.sourceSystem ?? null,
        } as never,
        select: { id: true },
      });
      return { targetId: updated.id };
    }

    const created = await db.student.create({
      data: {
        ...(n as Record<string, unknown>),
        tenantId: ctx.tenantId,
        campusId: ctx.campusId,
        sourceSystem: ctx.sourceSystem ?? null,
      } as never,
      select: { id: true },
    });
    return { targetId: created.id };
  },
};
