/**
 * The memberships migration on data shaped the old way (one school per
 * user, role grants without a school): every member gets a membership,
 * grants get their school, sessions keep theirs, the platform grant stays
 * platform-wide. Builds the old schema in its own throwaway database.
 */
import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import { join } from 'path';
import { migrate, ROOT, startDatabase, TestDatabase } from './support/database';

const MEMBERSHIPS = '20260901000000_school_memberships';

describe('memberships migration backfill', () => {
  let db: TestDatabase;
  let prisma: PrismaClient;

  const ids = {
    school: randomUUID(),
    member: randomUUID(),
    leaver: randomUUID(),
    platformAdmin: randomUUID(),
    systemRole: randomUUID(),
    customRole: randomUUID(),
    superRole: randomUUID(),
    session: randomUUID(),
  };

  beforeAll(async () => {
    db = await startDatabase();
    migrate(db.url, MEMBERSHIPS);
    prisma = new PrismaClient({ datasources: { db: { url: db.url } } });

    const sql = (text: string, ...values: unknown[]) => prisma.$executeRawUnsafe(text, ...values);
    await sql(
      `INSERT INTO tenants (id, name, subdomain, "nameKey", "updatedAt") VALUES ($1::uuid, 'Old School', 'old-school', 'oldschool', now())`,
      ids.school,
    );
    const user = (id: string, email: string, tenant: string | null, active: boolean, deleted: boolean) =>
      sql(
        `INSERT INTO users (id, email, "passwordHash", "tenantId", "isActive", "deletedAt", "updatedAt")
         VALUES ($1::uuid, $2, 'x', $3::uuid, $4, $5, now())`,
        id,
        email,
        tenant,
        active,
        deleted ? new Date('2026-01-01T00:00:00Z') : null,
      );
    await user(ids.member, 'member@example.invalid', ids.school, true, false);
    await user(ids.leaver, 'leaver@example.invalid', ids.school, false, true);
    await user(ids.platformAdmin, 'platform@example.invalid', null, true, false);

    const role = (id: string, tenant: string | null, key: string) =>
      sql(
        `INSERT INTO roles (id, "tenantId", key, name, "isSystem", "updatedAt") VALUES ($1::uuid, $2::uuid, $3, $3, $4, now())`,
        id,
        tenant,
        key,
        tenant === null,
      );
    await role(ids.systemRole, null, 'ORGANIZATION_ADMIN');
    await role(ids.customRole, ids.school, 'CUSTOM_TEACHER');
    await role(ids.superRole, null, 'SUPER_ADMIN');

    const grant = (userId: string, roleId: string) =>
      sql(`INSERT INTO user_roles ("userId", "roleId") VALUES ($1::uuid, $2::uuid)`, userId, roleId);
    await grant(ids.member, ids.systemRole);
    await grant(ids.member, ids.customRole);
    await grant(ids.platformAdmin, ids.superRole);

    await sql(
      `INSERT INTO refresh_tokens (id, "userId", "familyId", "expiresAt", "familyExpiresAt")
       VALUES ($1::uuid, $2::uuid, $3::uuid, now() + interval '1 day', now() + interval '30 days')`,
      ids.session,
      ids.member,
      randomUUID(),
    );

    migrate(db.url); // the rest, memberships first
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    db?.server.kill();
  });

  it('gives every user with a school a membership, keeping who had left', async () => {
    const memberships = await prisma.membership.findMany({ orderBy: { userId: 'asc' } });
    const byUser = new Map(memberships.map((m) => [m.userId, m]));
    expect(memberships).toHaveLength(2);
    expect(byUser.get(ids.member)).toMatchObject({ tenantId: ids.school, isActive: true, removedAt: null });
    expect(byUser.get(ids.leaver)).toMatchObject({ tenantId: ids.school, isActive: false });
    expect(byUser.get(ids.leaver)?.removedAt).not.toBeNull();
  });

  it('puts school grants in the school and keeps the platform grant platform-wide', async () => {
    const grants = await prisma.userRole.findMany();
    const of = (userId: string, roleId: string) => grants.find((g) => g.userId === userId && g.roleId === roleId);
    expect(of(ids.member, ids.systemRole)?.tenantId).toBe(ids.school);
    expect(of(ids.member, ids.customRole)?.tenantId).toBe(ids.school);
    expect(of(ids.platformAdmin, ids.superRole)?.tenantId).toBeNull();
    expect(new Set(grants.map((g) => g.id)).size).toBe(grants.length);
  });

  it('a platform grant cannot be given twice', async () => {
    await expect(
      prisma.userRole.create({ data: { userId: ids.platformAdmin, roleId: ids.superRole, tenantId: null } }),
    ).rejects.toThrow(/Unique constraint/);
  });

  it("sessions continue in the user's school", async () => {
    const session = await prisma.refreshToken.findUniqueOrThrow({ where: { id: ids.session } });
    expect(session.tenantId).toBe(ids.school);
  });

  it('leaves the schema exactly as schema.prisma describes', () => {
    // --exit-code: exits 2 (and execFileSync throws) on any difference.
    expect(() =>
      execFileSync(
        join(ROOT, 'node_modules/.bin/prisma'),
        ['migrate', 'diff', '--from-url', db.url, '--to-schema-datamodel', join(ROOT, 'prisma/schema.prisma'), '--exit-code'],
        { cwd: ROOT, stdio: 'pipe', env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: db.url, DIRECT_URL: db.url } },
      ),
    ).not.toThrow();
  });
});
