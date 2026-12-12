/**
 * Fills a school with one row of every table it owns, generated from the
 * Prisma schema, so tests cover tables nobody remembered to list (and new
 * tables automatically). Every text value carries the school's marker
 * (ZQA… / ZQB…): finding another school's marker in a response is a leak.
 */
import { Prisma } from '@prisma/client';
import { randomBytes, randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { DbScopes } from '../../../src/prisma/db-scope';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { MODULES } from '../../../src/rbac/rbac.constants';
import { SCHOOL_DATA } from '../../../src/tenants/offboarding/school-data';

type Model = (typeof Prisma.dmmf.datamodel.models)[number];
type Field = Model['fields'][number];
type Row = Record<string, unknown>;

const enums = new Map(Prisma.dmmf.datamodel.enums.map((e) => [e.name, e.values.map((v) => v.name)]));
const models = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));
const SCHOOL_MODELS = new Set(SCHOOL_DATA.map((m) => m.model.name));
const delegateOf = (name: string) => name.charAt(0).toLowerCase() + name.slice(1);

export interface SeededSchool {
  key: string;
  marker: string;
  tenantId: string;
  subdomain: string;
  adminId: string;
  /** One created row per model name. */
  rows: Map<string, Row>;
  /** Every id-like value this school owns (for leak detection). */
  ids: Set<string>;
}

const rand = () => randomBytes(5).toString('hex');

/**
 * Column types (@db.VarChar(2), @db.Uuid, …) are not in the runtime DMMF, so
 * read them from schema.prisma: "Model.field" → ["VarChar", 2].
 */
const NATIVE = (() => {
  const schema = readFileSync(join(__dirname, '..', '..', '..', 'prisma', 'schema.prisma'), 'utf8');
  const map = new Map<string, [string, number | null]>();
  let model: string | null = null;
  for (const line of schema.split('\n')) {
    const start = /^model (\w+) \{/.exec(line);
    if (start) model = start[1];
    else if (/^\}/.test(line)) model = null;
    else if (model) {
      const field = /^\s+(\w+)\s+\S+.*@db\.(\w+)(?:\((\d+)\))?/.exec(line);
      if (field) map.set(`${model}.${field[1]}`, [field[2], field[3] ? Number(field[3]) : null]);
    }
  }
  return map;
})();

let currentModel = '';
const nativeOf = (field: Field) => NATIVE.get(`${currentModel}.${field.name}`);
const maxLength = (field: Field): number | null => {
  const native = nativeOf(field);
  return native && (native[0] === 'VarChar' || native[0] === 'Char') ? native[1] : null;
};
const nativeKind = (field: Field): string | null => nativeOf(field)?.[0] ?? null;

function scalarValue(field: Field, marker: string): unknown {
  if (field.kind === 'enum') {
    const values = enums.get(field.type) ?? [];
    return field.isList ? [values[0]] : values[0];
  }
  let value: unknown;
  switch (field.type) {
    case 'String': {
      const kind = nativeKind(field);
      if (kind === 'Uuid') value = randomUUID();
      else if (kind === 'Inet') value = '192.0.2.1';
      else {
        const text = `${marker}${rand()}`;
        const max = maxLength(field);
        value = max ? text.slice(0, max) : text;
      }
      break;
    }
    case 'Int':
      value = 1;
      break;
    case 'BigInt':
      value = BigInt(1);
      break;
    case 'Float':
      value = 1;
      break;
    case 'Decimal':
      value = '1';
      break;
    case 'Boolean':
      value = false;
      break;
    case 'DateTime':
      value = nativeKind(field) === 'Date' ? new Date('2026-01-05T00:00:00Z') : new Date();
      break;
    case 'Json':
      value = { note: `${marker}${rand()}` };
      break;
    case 'Bytes':
      value = Buffer.from(marker);
      break;
    default:
      throw new Error(`No generator for ${field.type}`);
  }
  return field.isList ? [value] : value;
}

/**
 * Build one row of `model` for a school: required scalars generated, text
 * fields marked, foreign keys pointing at this school's rows (or at shared
 * catalog rows such as permissions).
 */
export async function buildRow(
  prisma: PrismaService,
  model: Model,
  school: SeededSchool,
  extra: Row = {},
): Promise<Row> {
  currentModel = model.name;
  const row: Row = {};
  const fkFields = new Set<string>();
  for (const relation of model.fields.filter((f) => f.kind === 'object' && f.relationFromFields?.length)) {
    const from = relation.relationFromFields as string[];
    const to = (relation.relationToFields as string[] | undefined) ?? ['id'];
    from.forEach((f) => fkFields.add(f));
    let target: Row | undefined;
    if (relation.type === 'Tenant') target = { id: school.tenantId };
    else if (relation.type === 'User') target = { id: school.adminId };
    else if (relation.type === model.name) target = undefined; // no self links
    else if (SCHOOL_MODELS.has(relation.type)) target = school.rows.get(relation.type);
    // Only global catalog rows (permissions) are shared between schools.
    else target = await sharedRow(prisma, relation.type);
    if (!target) {
      if (relation.isRequired) throw new Error(`${model.name}.${relation.name} needs a ${relation.type} first`);
      continue;
    }
    from.forEach((f, i) => (row[f] = target![to[i]]));
  }
  for (const field of model.fields) {
    if (field.kind === 'object' || fkFields.has(field.name) || field.name in row) continue;
    if (field.name === 'tenantId') {
      row.tenantId = school.tenantId;
      continue;
    }
    if (field.isUpdatedAt || field.isGenerated) continue;
    // Text gets marked even when optional, so leaks are visible.
    const isText = field.type === 'String' && !['Uuid', 'Inet'].includes(nativeKind(field) ?? '');
    if (field.hasDefaultValue && !isText) continue;
    if (!field.isRequired && !isText) continue;
    if (field.isId && field.hasDefaultValue) continue;
    row[field.name] = scalarValue(field, school.marker);
  }
  return { ...row, ...extra };
}

/** A catalog row shared by every school (permissions), created once. */
async function sharedRow(prisma: PrismaService, modelName: string): Promise<Row | undefined> {
  const delegate = (prisma as unknown as Record<string, { findFirst: () => Promise<Row | null>; create: (a: { data: Row }) => Promise<Row> }>)[delegateOf(modelName)];
  const existing = await delegate.findFirst();
  if (existing) return existing;
  const model = models.get(modelName)!;
  if (model.fields.some((f) => f.name === 'tenantId' && f.isRequired)) return undefined;
  const data: Row = {};
  currentModel = model.name;
  for (const field of model.fields) {
    if (field.kind === 'object' || field.hasDefaultValue || field.isUpdatedAt || !field.isRequired) continue;
    data[field.name] = scalarValue(field, 'SHARED');
  }
  return delegate.create({ data });
}

const isIdLike = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);

/**
 * Create a school with an ORGANIZATION_ADMIN and one row of every table it
 * owns. Runs in platform scope (works with or without row-level security).
 */
export function seedSchool(prisma: PrismaService, key: string): Promise<SeededSchool> {
  return DbScopes.asPlatform('test seed', async () => {
    const marker = `ZQ${key}`;
    const suffix = rand();
    const tenant = await prisma.tenant.create({
      data: {
        name: `${marker} School ${suffix}`,
        nameKey: `${marker.toLowerCase()}school${suffix}`,
        subdomain: `${marker.toLowerCase()}-${suffix}`,
        status: 'ACTIVE',
        maxUsers: 1000,
      },
    });
    const admin = await prisma.user.create({
      data: {
        email: `${marker.toLowerCase()}-admin-${suffix}@example.invalid`,
        passwordHash: 'x',
        firstName: `${marker}Admin`,
        emailVerified: true,
        tenantId: tenant.id,
      },
    });
    const school: SeededSchool = {
      key,
      marker,
      tenantId: tenant.id,
      subdomain: tenant.subdomain,
      adminId: admin.id,
      rows: new Map([
        ['Tenant', tenant as unknown as Row],
        ['User', admin as unknown as Row],
      ]),
      ids: new Set([tenant.id, admin.id]),
    };

    const role = await prisma.role.upsert({
      where: { tenantId_key: { tenantId: tenant.id, key: 'ORGANIZATION_ADMIN' } },
      update: {},
      create: { tenantId: tenant.id, key: 'ORGANIZATION_ADMIN', name: `${marker} Org admin` },
    });
    await grantAllPermissions(prisma, role.id);
    school.rows.set(
      'RolePermission',
      (await prisma.rolePermission.findFirstOrThrow({ where: { roleId: role.id } })) as unknown as Row,
    );
    const membership = await prisma.membership.create({ data: { userId: admin.id, tenantId: tenant.id } });
    const grant = await prisma.userRole.create({ data: { userId: admin.id, roleId: role.id, tenantId: tenant.id } });
    school.rows.set('Role', role as unknown as Row);
    school.rows.set('Membership', membership as unknown as Row);
    school.rows.set('UserRole', grant as unknown as Row);

    for (const entry of SCHOOL_DATA) {
      const name = entry.model.name;
      if (school.rows.has(name)) continue;
      const data = await buildRow(prisma, entry.model, school);
      const created = await (prisma as unknown as Record<string, { create: (a: { data: Row }) => Promise<Row> }>)[
        entry.delegate
      ].create({ data });
      school.rows.set(name, created);
    }

    for (const row of school.rows.values()) {
      for (const value of Object.values(row)) if (isIdLike(value)) school.ids.add(value);
    }
    // Shared rows (permissions, system roles) are not the school's.
    for (const shared of await prisma.permission.findMany({ select: { id: true } })) school.ids.delete(shared.id);
    school.ids.delete(admin.tenantId ?? '');
    school.ids.add(tenant.id);
    return school;
  });
}

/** The tenant root gets every permission there is (module:manage). */
async function grantAllPermissions(prisma: PrismaService, roleId: string): Promise<void> {
  for (const module of MODULES) {
    const permission = await prisma.permission.upsert({
      where: { module_action: { module, action: 'manage' } },
      update: {},
      create: { module, action: 'manage' },
    });
    await prisma.rolePermission.upsert({
      where: { roleId_permissionId: { roleId, permissionId: permission.id } },
      update: {},
      create: { roleId, permissionId: permission.id },
    });
  }
}
