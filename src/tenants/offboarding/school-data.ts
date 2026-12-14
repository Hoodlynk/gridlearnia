import { Prisma } from '@prisma/client';

/**
 * Which rows belong to one school, model by model, derived from the Prisma
 * schema. Drives the per-school export (data portability, and the backup a
 * purge requires) and its restore.
 *
 * Every model must be classified: the unit test fails when a new model is
 * added without a rule here, so a new table can't silently be left out of a
 * school's export (or leak into another school's).
 */

type Model = (typeof Prisma.dmmf.datamodel.models)[number];
type Where = Record<string, unknown>;

export const MODELS: readonly Model[] = Prisma.dmmf.datamodel.models;
const byName = new Map(MODELS.map((m) => [m.name, m]));

/** Not school data: sessions, sign-in secrets, onboarding, global catalogs. */
const SKIPPED = new Set([
  'LoginTwoFactorCode',
  'RefreshToken',
  'EmailVerificationToken',
  'PasswordResetToken',
  'SchoolRequest',
  'SchoolRequestDocument',
  'Permission',
]);

/** Tables without tenantId: belong to the school through their parent. */
const VIA_PARENT: Record<string, (tenantId: string) => Where> = {
  GradingBand: (tenantId) => ({ scheme: { tenantId } }),
  AcademicTerm: (tenantId) => ({ academicYear: { tenantId } }),
  RolePermission: (tenantId) => ({ role: { tenantId } }),
  StudentGuardian: (tenantId) => ({ student: { tenantId } }),
  DepartmentSubject: (tenantId) => ({ department: { tenantId } }),
  ExamPaperItem: (tenantId) => ({ paper: { tenantId } }),
};

/**
 * People are platform-wide; a school exports its members' identity only,
 * never password hashes, lockout state or sign-in IPs.
 */
export const USER_EXPORT_FIELDS = [
  'id',
  'email',
  'firstName',
  'lastName',
  'phone',
  'avatarUrl',
  'emailVerified',
  'emailVerifiedAt',
  'createdAt',
] as const;

export interface ExportedModel {
  model: Model;
  /** Prisma client delegate name, e.g. "academicYear". */
  delegate: string;
  where: (tenantId: string) => Where;
  select?: Record<string, true>;
}

const delegateOf = (m: Model) => m.name.charAt(0).toLowerCase() + m.name.slice(1);

function ruleFor(model: Model): ExportedModel | null {
  const delegate = delegateOf(model);
  if (SKIPPED.has(model.name)) return null;
  if (model.name === 'Tenant') return { model, delegate, where: (id) => ({ id }) };
  if (model.name === 'User') {
    return {
      model,
      delegate,
      where: (tenantId) => ({ memberships: { some: { tenantId } } }),
      select: Object.fromEntries(USER_EXPORT_FIELDS.map((f) => [f, true])),
    };
  }
  if (VIA_PARENT[model.name]) return { model, delegate, where: VIA_PARENT[model.name] };
  // tenantId NOT NULL: the school's rows. Nullable (roles, curricula, …,
  // user_roles, audit_logs): the school's own rows, never shared system rows.
  if (model.fields.some((f) => f.name === 'tenantId')) {
    return { model, delegate, where: (tenantId) => ({ tenantId }) };
  }
  throw new Error(
    `Model ${model.name} has no school-data rule: add it to src/tenants/offboarding/school-data.ts`,
  );
}

/** Foreign keys of a model that point at another exported model. */
export function foreignKeys(model: Model) {
  return model.fields
    .filter((f) => f.kind === 'object' && (f.relationFromFields?.length ?? 0) > 0)
    .map((f) => ({
      target: f.type,
      fields: f.relationFromFields as string[],
      required: f.isRequired,
    }));
}

/**
 * Insert order: every model after the models its *required* foreign keys
 * point to. Optional keys that point forward (staff ↔ department heads) are
 * inserted as null and filled in afterwards; see `deferredKeys`.
 */
function insertionOrder(models: ExportedModel[]): ExportedModel[] {
  const names = new Set(models.map((m) => m.model.name));
  const pending = new Map(models.map((m) => [m.model.name, m]));
  const ordered: ExportedModel[] = [];
  while (pending.size > 0) {
    const ready = [...pending.values()].filter((m) =>
      foreignKeys(m.model).every(
        (fk) =>
          !fk.required ||
          !names.has(fk.target) ||
          fk.target === m.model.name ||
          !pending.has(fk.target),
      ),
    );
    if (ready.length === 0) {
      throw new Error(`Required foreign keys form a cycle among: ${[...pending.keys()].join(', ')}`);
    }
    for (const m of ready) {
      ordered.push(m);
      pending.delete(m.model.name);
    }
  }
  return ordered;
}

export const SCHOOL_DATA: readonly ExportedModel[] = insertionOrder(
  MODELS.map(ruleFor).filter((m): m is ExportedModel => m !== null),
);

/** Optional foreign-key columns that point at a model inserted later. */
export function deferredKeys(model: Model): string[] {
  const position = new Map(SCHOOL_DATA.map((m, i) => [m.model.name, i]));
  const mine = position.get(model.name) ?? -1;
  return foreignKeys(model)
    .filter((fk) => !fk.required && (position.get(fk.target) ?? -1) >= mine)
    .flatMap((fk) => fk.fields);
}

/** Columns holding a user id (remapped on restore when the person already exists). */
export function userKeys(model: Model): string[] {
  return foreignKeys(model)
    .filter((fk) => fk.target === 'User')
    .flatMap((fk) => fk.fields);
}

export function jsonFields(model: Model): string[] {
  return model.fields.filter((f) => f.kind === 'scalar' && f.type === 'Json').map((f) => f.name);
}

/** BigInt columns (audit_logs.id): exported as strings, JSON has no 64-bit ints. */
export function bigIntFields(model: Model): string[] {
  return model.fields.filter((f) => f.kind === 'scalar' && f.type === 'BigInt').map((f) => f.name);
}

export function modelNamed(name: string): Model | undefined {
  return byName.get(name);
}
