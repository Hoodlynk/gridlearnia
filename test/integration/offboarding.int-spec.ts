/**
 * Offboarding a school end to end, under row-level security: soft delete,
 * the purge safeguards (retention, export, typed subdomain), the purge
 * itself (every row, and accounts that belonged only there), and a restore
 * from the export that gives back exactly what was there. The other school
 * must not notice any of it.
 */
import { randomBytes } from 'crypto';
import { AuditService } from '../../src/audit/audit.service';
import { DbScopes } from '../../src/prisma/db-scope';
import { ROLE_KEYS } from '../../src/rbac/rbac.constants';
import { OffboardingService } from '../../src/tenants/offboarding/offboarding.service';
import { bootApp, TestApp, useAppRole } from './support/app';
import { SeededSchool, seedSchool } from './support/seed';
import { snapshot } from './support/sweep';

describe('offboarding a school', () => {
  let t: TestApp;
  let a: SeededSchool;
  let b: SeededSchool;
  let c: SeededSchool;
  let superAdmin: string;
  let token: string;
  let beforeA: Record<string, unknown[]>;
  let beforeB: Record<string, unknown[]>;
  let archive: Buffer;

  const platform = <T>(fn: () => Promise<T>) => DbScopes.asPlatform('test', fn);
  const call = (method: string, path: string, body?: unknown) =>
    t.request(method, `/api/v1/platform/tenants${path}`, token, body);
  /** What a restore can't give back unchanged: the school returns suspended. */
  const comparable = (snap: Record<string, unknown[]>) => ({
    ...snap,
    Tenant: (snap.Tenant as Record<string, unknown>[]).map(
      ({ status: _s, deletedAt: _d, updatedAt: _u, ...rest }) => rest,
    ),
  });

  beforeAll(async () => {
    t = await bootApp('enforce');
    [a, b, c] = [await seedSchool(t.prisma, 'A'), await seedSchool(t.prisma, 'B'), await seedSchool(t.prisma, 'C')];
    superAdmin = await platform(async () => {
      const role =
        (await t.prisma.role.findFirst({ where: { tenantId: null, key: ROLE_KEYS.SUPER_ADMIN } })) ??
        (await t.prisma.role.create({ data: { key: ROLE_KEYS.SUPER_ADMIN, name: 'Super admin', isSystem: true } }));
      const user = await t.prisma.user.create({
        data: {
          email: `zq-platform-${randomBytes(4).toString('hex')}@example.invalid`,
          passwordHash: 'x',
          firstName: 'Platform',
          emailVerified: true,
        },
      });
      await t.prisma.userRole.create({ data: { userId: user.id, roleId: role.id, tenantId: null } });
      return user.id;
    });
    token = await t.tokenFor(superAdmin, null);
    beforeA = await snapshot(t.prisma, a);
    beforeB = await snapshot(t.prisma, b);
  });
  beforeEach(() => useAppRole(t.prisma, true));
  afterEach(() => useAppRole(t.prisma, false).catch(() => undefined));
  afterAll(() => t?.close());

  it('a purge is refused until the school is deleted, past retention, exported and named', async () => {
    const purge = (confirmSubdomain = a.subdomain) => call('POST', `/${a.tenantId}/purge`, { confirmSubdomain });

    expect((await purge()).status).toBe(409); // not deleted
    expect((await call('DELETE', `/${a.tenantId}`)).status).toBe(200);
    expect((await purge()).status).toBe(409); // within retention

    await platform(() =>
      t.prisma.tenant.update({
        where: { id: a.tenantId },
        data: { deletedAt: new Date(Date.now() - 31 * 86_400_000) },
      }),
    );
    expect((await purge()).status).toBe(409); // no export since deletion
    expect((await purge('someone-else')).status).toBe(400);
  });

  it('a school admin cannot reach the offboarding routes', async () => {
    const asSchool = await t.tokenFor(b.adminId, b.tenantId);
    for (const path of [`/${b.tenantId}/export`, `/${b.tenantId}/purge`, `/${b.tenantId}/undelete`, '/restore']) {
      const response = await t.request('POST', `/api/v1/platform/tenants${path}`, asSchool, {});
      expect([path, response.status]).toEqual([path, 403]);
    }
  });

  it('purging removes every row and the accounts that belonged only there; others are untouched', async () => {
    const offboarding = t.app.get(OffboardingService);
    const exported = await platform(() => offboarding.buildExport(a.tenantId));
    archive = exported.archive;
    expect(exported.header.counts.Student).toBeGreaterThan(0);
    await platform(() =>
      t.app.get(AuditService).record({
        action: 'TENANT_EXPORTED',
        tenantId: a.tenantId,
        actorId: superAdmin,
        resourceType: 'tenant',
        resourceId: a.tenantId,
        summary: 'test export',
      }),
    );

    const purged = await call('POST', `/${a.tenantId}/purge`, { confirmSubdomain: a.subdomain });
    expect([200, 201]).toContain(purged.status);
    expect(purged.json().data).toMatchObject({ purged: true, accountsDeleted: 1 });

    await useAppRole(t.prisma, false);
    const left = Object.entries(await snapshot(t.prisma, a)).filter(([, rows]) => rows.length > 0);
    expect(left).toEqual([]);
    expect(await platform(() => t.prisma.user.count({ where: { id: a.adminId } }))).toBe(0);
    expect(await snapshot(t.prisma, b)).toEqual(beforeB);
  });

  it('restoring the export gives the school back exactly (suspended), once', async () => {
    const offboarding = t.app.get(OffboardingService);
    const result = await platform(() => offboarding.restore(archive, superAdmin));
    expect(result.restored).toBe(true);

    await useAppRole(t.prisma, false);
    const after = await snapshot(t.prisma, a);
    expect(comparable(after)).toEqual(comparable(beforeA));
    expect((after.Tenant[0] as { status: string }).status).toBe('SUSPENDED');
    expect(await snapshot(t.prisma, b)).toEqual(beforeB);

    await useAppRole(t.prisma, true);
    await expect(platform(() => offboarding.restore(archive, superAdmin))).rejects.toMatchObject({ status: 409 });
  });

  it('undelete brings a deleted school back, suspended', async () => {
    expect((await call('DELETE', `/${c.tenantId}`)).status).toBe(200);
    const undone = await call('POST', `/${c.tenantId}/undelete`);
    expect([200, 201]).toContain(undone.status);
    expect(undone.json().data.status).toBe('SUSPENDED');
    const tenant = await platform(() => t.prisma.tenant.findUniqueOrThrow({ where: { id: c.tenantId } }));
    expect(tenant.deletedAt).toBeNull();
  });
});
