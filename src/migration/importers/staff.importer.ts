import {
  EmploymentType,
  ImportEntity,
  ImportMode,
  StaffStatus,
} from '@prisma/client';
import { FieldReader } from './fields';
import {
  CommitResult,
  Db,
  EntityImporter,
  ImportContext,
  ValidationResult,
} from './types';

const EMPLOYMENT_LOOKUP: Record<string, EmploymentType> = {
  fulltime: EmploymentType.FULL_TIME,
  full: EmploymentType.FULL_TIME,
  permanent: EmploymentType.FULL_TIME,
  tsc: EmploymentType.FULL_TIME,
  parttime: EmploymentType.PART_TIME,
  part: EmploymentType.PART_TIME,
  contract: EmploymentType.CONTRACT,
  contractual: EmploymentType.CONTRACT,
  bom: EmploymentType.CONTRACT,
  volunteer: EmploymentType.VOLUNTEER,
  intern: EmploymentType.VOLUNTEER,
  attachment: EmploymentType.VOLUNTEER,
};

const STATUS_LOOKUP: Record<string, StaffStatus> = {
  active: StaffStatus.ACTIVE,
  current: StaffStatus.ACTIVE,
  serving: StaffStatus.ACTIVE,
  inactive: StaffStatus.INACTIVE,
  onleave: StaffStatus.INACTIVE,
  leave: StaffStatus.INACTIVE,
  suspended: StaffStatus.SUSPENDED,
  terminated: StaffStatus.TERMINATED,
  exited: StaffStatus.TERMINATED,
  resigned: StaffStatus.TERMINATED,
  left: StaffStatus.TERMINATED,
};

/**
 * Teachers and other employees.
 *
 * A named department is matched, never created — departments carry a head and
 * a subject list that a staff file has no way to express, so inventing one
 * from a spelling in a spreadsheet would produce a half-formed record. An
 * unknown department is a row error the school can fix in one place.
 *
 * Importing staff does NOT create login accounts. A teacher gets access by
 * being invited, which is what puts them through email verification and role
 * assignment; a bulk file cannot safely grant either.
 */
export const staffImporter: EntityImporter = {
  entity: ImportEntity.STAFF,
  label: 'Teachers & staff',
  description:
    'Teaching and non-teaching employees. Creates staff records only — invite them separately to give them logins.',
  columns: [
    {
      name: 'staffNumber',
      aliases: ['staff_no', 'staff no', 'staffno', 'employee no', 'payroll no', 'tsc no'],
      required: true,
      description: 'Unique within the school',
      example: 'TCH-014',
    },
    {
      name: 'externalId',
      aliases: ['external_id', 'old id', 'legacy id', 'source id'],
      description:
        'The employee id in the system you are migrating from — recommended so a re-import matches instead of duplicating.',
      example: '5521',
    },
    { name: 'title', description: 'Mr, Ms, Mrs, Dr…', example: 'Mr' },
    { name: 'firstName', aliases: ['first name', 'given name'], required: true, description: '', example: 'Peter' },
    { name: 'middleName', aliases: ['middle name', 'other names'], description: '', example: 'Kamau' },
    { name: 'lastName', aliases: ['last name', 'surname', 'family name'], required: true, description: '', example: 'Njoroge' },
    { name: 'email', description: '', example: 'p.njoroge@example.com' },
    { name: 'phone', aliases: ['mobile', 'telephone', 'phone number'], description: '', example: '+254712345678' },
    { name: 'employmentType', aliases: ['employment type', 'terms', 'employment'], description: 'full time, part time, contract, volunteer', example: 'full time' },
    { name: 'status', description: 'active, inactive, suspended, terminated', example: 'active' },
    { name: 'joinedOn', aliases: ['joined on', 'date joined', 'hire date', 'employment date'], description: 'YYYY-MM-DD or DD/MM/YYYY', example: '2019-05-06' },
    { name: 'department', aliases: ['department name', 'dept'], description: 'Must already exist — matched, never created', example: 'Sciences' },
    { name: 'maxPeriodsPerDay', aliases: ['max periods', 'max lessons', 'daily load'], description: 'Timetable load cap; blank uses the school default', example: '6' },
  ],

  async validate(
    db: Db,
    ctx: ImportContext,
    raw: Record<string, string>,
  ): Promise<ValidationResult> {
    const f = new FieldReader(raw);

    const staffNumber = f.required('staffNumber', [
      'staffNumber',
      'staff_no',
      'staff no',
      'staffno',
      'employee no',
      'payroll no',
      'tsc no',
    ]);
    const externalId = f.optional([
      'externalId',
      'external_id',
      'old id',
      'legacy id',
      'source id',
    ]);
    const firstName = f.required('firstName', ['firstName', 'first name', 'given name']);
    const lastName = f.required('lastName', ['lastName', 'last name', 'surname', 'family name']);
    const middleName = f.optional(['middleName', 'middle name', 'other names']);
    const title = f.optional(['title', 'salutation']);
    const email = f.email('email', ['email', 'e-mail', 'email address']);
    const phone = f.optional(['phone', 'mobile', 'telephone', 'phone number']);
    const joinedOn = f.date('joinedOn', [
      'joinedOn',
      'joined on',
      'date joined',
      'hire date',
      'employment date',
    ]);
    const employmentType = f.enum(
      'employmentType',
      ['employmentType', 'employment type', 'terms', 'employment'],
      EMPLOYMENT_LOOKUP,
      { fallback: EmploymentType.FULL_TIME },
    );
    const status = f.enum('status', ['status'], STATUS_LOOKUP, {
      fallback: StaffStatus.ACTIVE,
    });
    const maxPeriodsPerDay = f.number(
      'maxPeriodsPerDay',
      ['maxPeriodsPerDay', 'max periods', 'max lessons', 'daily load'],
      { min: 1, max: 20 },
    );
    const departmentName = f.optional(['department', 'department name', 'dept']);

    if (!f.ok) return { errors: f.errors };

    let departmentId: string | null = null;
    if (departmentName) {
      const department = await db.department.findFirst({
        where: {
          tenantId: ctx.tenantId,
          deletedAt: null,
          name: { equals: departmentName, mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (!department) {
        f.fail(
          'department',
          `no department named "${departmentName}" exists — create it under Teachers first`,
        );
        return { errors: f.errors };
      }
      departmentId = department.id;
    }

    // External id first, then the staff number — the same order the roster
    // importer uses, so a school that migrated with ids stays matched even if
    // they renumber staff afterwards.
    const existing = await db.staff.findFirst({
      where: {
        tenantId: ctx.tenantId,
        deletedAt: null,
        OR: [
          ...(externalId ? [{ externalId }] : []),
          { staffNumber: staffNumber! },
        ],
      },
      select: { id: true },
    });

    return {
      errors: [],
      matchedId: existing?.id,
      normalized: {
        staffNumber,
        externalId: externalId ?? null,
        title: title ?? null,
        firstName,
        middleName: middleName ?? null,
        lastName,
        email: email ?? null,
        phone: phone ?? null,
        employmentType,
        status,
        joinedOn: joinedOn ?? null,
        departmentId,
        maxPeriodsPerDay: maxPeriodsPerDay ?? null,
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
      const updated = await db.staff.update({
        where: { id: matchedId, tenantId: ctx.tenantId },
        data: {
          ...(n as Record<string, unknown>),
          sourceSystem: ctx.sourceSystem ?? null,
        } as never,
        select: { id: true },
      });
      return { targetId: updated.id };
    }

    const created = await db.staff.create({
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
