/**
 * Background work for a school (runTenantJob): it re-checks the school when
 * it runs, and is pinned to that school, so under row-level security a job
 * can't touch another school's rows even when it was handed their ids.
 */
import { DbScopes } from '../../src/prisma/db-scope';
import { runTenantJob } from '../../src/prisma/tenant-job';
import { bootApp, TestApp, useAppRole } from './support/app';
import { SeededSchool, seedSchool } from './support/seed';

describe('background jobs for a school', () => {
  let t: TestApp;
  let a: SeededSchool;
  let b: SeededSchool;

  beforeAll(async () => {
    t = await bootApp('enforce');
    a = await seedSchool(t.prisma, 'A');
    b = await seedSchool(t.prisma, 'B');
  });
  beforeEach(() => useAppRole(t.prisma, true));
  afterEach(() => useAppRole(t.prisma, false).catch(() => undefined));
  afterAll(() => t?.close());

  it("runs in the school's scope and sees only that school", async () => {
    const campusOfB = b.rows.get('Campus')!.id as string;
    const result = await runTenantJob(t.prisma, a.tenantId, 'test', async () => ({
      scope: DbScopes.current(),
      campuses: (await t.prisma.campus.findMany({ select: { tenantId: true } })).map((c) => c.tenantId),
      byIdOfB: await t.prisma.campus.findUnique({ where: { id: campusOfB } }),
      updatedOfB: (await t.prisma.campus.updateMany({ where: { id: campusOfB }, data: { name: 'x' } })).count,
    }));
    expect(result?.scope).toMatchObject({ kind: 'school', tenantId: a.tenantId });
    expect(new Set(result?.campuses)).toEqual(new Set([a.tenantId]));
    expect(result?.byIdOfB).toBeNull();
    expect(result?.updatedOfB).toBe(0);
  });

  it('is skipped when the school was suspended or deleted after it was queued', async () => {
    await DbScopes.asPlatform('test', () =>
      t.prisma.tenant.update({ where: { id: b.tenantId }, data: { status: 'SUSPENDED' } }),
    );
    let ran = false;
    const result = await runTenantJob(t.prisma, b.tenantId, 'test', async () => {
      ran = true;
      return 'done';
    });
    expect(result).toBeUndefined();
    expect(ran).toBe(false);
  });
});
