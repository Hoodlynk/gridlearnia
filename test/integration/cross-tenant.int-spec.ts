/**
 * The cross-tenant suite: two fully populated schools, and school A's
 * administrator (every permission) aims every route that takes an id at
 * school B's records. Nothing of B may come back, change, or get linked
 * from A. Run twice: with isolation by application filters only, and with
 * Postgres row-level security enforced on top; A's own requests must behave
 * the same in both.
 */
import { bootApp, TestApp, useAppRole } from './support/app';
import { SeededSchool, seedSchool } from './support/seed';
import { crossLinks, Finding, requestsFor, snapshot, sweep } from './support/sweep';

const READ = ['GET'];
const WRITE = ['POST', 'PATCH', 'PUT', 'DELETE'];

const report = (findings: Finding[]) =>
  findings.map((f) => `${f.status} ${f.request}: ${f.problem}`).join('\n');

describe('cross-tenant isolation', () => {
  let t: TestApp;
  let a: SeededSchool;
  let b: SeededSchool;
  let before: Record<string, unknown[]>;
  const ownStatuses = new Map<string, number>();

  afterEach(async () => {
    // Leave the shared database role as found, whatever a test did.
    if (t) await useAppRole(t.prisma, false).catch(() => undefined);
  });

  afterAll(async () => {
    await t?.close();
  });

  describe('application filters only (DB_RLS=off)', () => {
    beforeAll(async () => {
      t = await bootApp('off');
      a = await seedSchool(t.prisma, 'A');
      b = await seedSchool(t.prisma, 'B');
      before = await snapshot(t.prisma, b);
    });

    it("A's own records: every read route answers (baseline for the RLS run)", async () => {
      const token = await t.tokenFor(a.adminId, a.tenantId);
      const { findings, statuses } = await sweep(t, token, requestsFor(t.routes, a, READ), b);
      statuses.forEach((status, request) => ownStatuses.set(request, status));
      expect(report(findings)).toBe('');
      const ok = [...statuses.values()].filter((s) => s === 200).length;
      expect(ok).toBeGreaterThan(20);
    });

    it("A reading B's records gets nothing of B", async () => {
      const token = await t.tokenFor(a.adminId, a.tenantId);
      const { findings } = await sweep(t, token, requestsFor(t.routes, b, READ), b);
      expect(report(findings)).toBe('');
    });
  });

  describe('row-level security enforced (DB_RLS=enforce, app role)', () => {
    beforeAll(async () => {
      await t.close();
      t = await bootApp('enforce');
    });
    beforeEach(() => useAppRole(t.prisma, true));

    it("A's own records behave exactly as without RLS", async () => {
      const token = await t.tokenFor(a.adminId, a.tenantId);
      const { findings, statuses } = await sweep(t, token, requestsFor(t.routes, a, READ), b);
      expect(report(findings)).toBe('');
      const changed = [...statuses]
        .filter(([request, status]) => ownStatuses.get(request) !== status)
        .map(([request, status]) => `${request}: ${ownStatuses.get(request)} without RLS, ${status} with`);
      expect(changed.join('\n')).toBe('');
    });

    it("A reading B's records gets nothing of B", async () => {
      const token = await t.tokenFor(a.adminId, a.tenantId);
      const { findings } = await sweep(t, token, requestsFor(t.routes, b, READ), b);
      expect(report(findings)).toBe('');
    });

    it("A writing to B's records changes nothing of B and links nothing to it", async () => {
      const token = await t.tokenFor(a.adminId, a.tenantId);
      const { findings } = await sweep(t, token, requestsFor(t.routes, b, WRITE), b);
      expect(report(findings)).toBe('');
      await useAppRole(t.prisma, false);
      expect(await snapshot(t.prisma, b)).toEqual(before);
      expect((await crossLinks(t.prisma, a, b)).join('\n')).toBe('');
    });
  });

  describe('application filters alone also stop writes (DB_RLS=off)', () => {
    beforeAll(async () => {
      await t.close();
      t = await bootApp('off');
    });

    it("A writing to B's records changes nothing of B and links nothing to it", async () => {
      const token = await t.tokenFor(a.adminId, a.tenantId);
      const { findings } = await sweep(t, token, requestsFor(t.routes, b, WRITE), b);
      expect(report(findings)).toBe('');
      expect(await snapshot(t.prisma, b)).toEqual(before);
      expect((await crossLinks(t.prisma, a, b)).join('\n')).toBe('');
    });
  });
});
