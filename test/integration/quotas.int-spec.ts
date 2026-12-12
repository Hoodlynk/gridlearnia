/**
 * Plan limits per school: seats (members + pending invitations), storage and
 * daily API calls. Monitor mode only records the crossing; enforce mode
 * refuses. API-call totals are shared between server instances through
 * tenant_usage_daily.
 */
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../../src/audit/audit.service';
import { DbScopes } from '../../src/prisma/db-scope';
import { QuotaMode, QuotaService } from '../../src/quotas/quota.service';
import { StorageService } from '../../src/storage/storage.service';
import { bootApp, TestApp } from './support/app';
import { SeededSchool, seedSchool } from './support/seed';

describe('per-school quotas', () => {
  let t: TestApp;
  let s: SeededSchool;
  const services: QuotaService[] = [];

  /** A QuotaService as a server instance in the given mode would have it. */
  const instance = (mode: QuotaMode) => {
    const config = { get: (key: string) => (key === 'quotas.mode' ? mode : undefined) } as ConfigService;
    const service = new QuotaService(t.prisma, t.app.get(StorageService), t.app.get(AuditService), config);
    services.push(service);
    return service;
  };
  const platform = <T>(fn: () => Promise<T>) => DbScopes.asPlatform('test', fn);
  const auditCount = (kind: string) =>
    platform(() =>
      t.prisma.auditLog.count({
        where: { tenantId: s.tenantId, action: 'QUOTA_EXCEEDED', metadata: { path: ['kind'], equals: kind } },
      }),
    );
  const eventually = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 50 && !(await check()); i++) await new Promise((r) => setTimeout(r, 20));
  };

  beforeAll(async () => {
    t = await bootApp('off');
    s = await seedSchool(t.prisma, 'Q');
  });
  afterAll(async () => {
    for (const service of services) await service.onModuleDestroy();
    await t?.close();
  });

  describe('seats', () => {
    // One member (the admin), no invitations, two seats.
    beforeAll(() =>
      platform(async () => {
        await t.prisma.invitation.deleteMany({ where: { tenantId: s.tenantId } });
        await t.prisma.tenant.update({ where: { id: s.tenantId }, data: { maxUsers: 2 } });
      }),
    );

    it('a school under its limit can add a member', async () => {
      await expect(platform(() => instance('enforce').assertCanAddMember(s.tenantId))).resolves.toBeUndefined();
    });

    it('a pending invitation holds a seat', async () => {
      await platform(() =>
        t.prisma.invitation.create({
          data: {
            tenantId: s.tenantId,
            email: `zqq-pending-${Date.now()}@example.invalid`,
            tokenHash: `zqq-${Date.now()}`,
            invitedBy: s.adminId,
            expiresAt: new Date(Date.now() + 86_400_000),
            status: 'PENDING',
          },
        }),
      );
      await expect(platform(() => instance('enforce').assertCanAddMember(s.tenantId))).rejects.toMatchObject({
        status: 403,
      });
    });

    it('monitor mode lets it through and records the crossing once a day', async () => {
      const before = await auditCount('users');
      const monitor = instance('monitor');
      await platform(() => monitor.assertCanAddMember(s.tenantId));
      await platform(() => monitor.assertCanAddMember(s.tenantId));
      await eventually(async () => (await auditCount('users')) > before);
      await new Promise((r) => setTimeout(r, 100));
      expect((await auditCount('users')) - before).toBe(1);
    });
  });

  describe('storage', () => {
    it('an upload over the plan is refused in enforce mode only', async () => {
      await platform(() => t.prisma.tenant.update({ where: { id: s.tenantId }, data: { maxStorageGb: 0 } }));
      await expect(platform(() => instance('enforce').assertStorageAvailable(s.tenantId, 1))).rejects.toMatchObject({
        status: 403,
      });
      await expect(platform(() => instance('monitor').assertStorageAvailable(s.tenantId, 1))).resolves.toBeUndefined();
    });
  });

  describe('API calls per day', () => {
    it('the call over the limit gets 429, and the count is shared between instances', async () => {
      const tenant = { id: s.tenantId, maxApiCallsPerDay: 5 };
      const first = instance('enforce');
      for (let i = 0; i < 3; i++) first.recordApiCall(tenant);
      await first.flush();

      // Another server: knows nothing yet; after its own flush it reads the shared total.
      const second = instance('enforce');
      second.recordApiCall(tenant);
      await second.flush();
      second.recordApiCall(tenant); // 5th
      expect(() => second.recordApiCall(tenant)).toThrow(expect.objectContaining({ status: 429 }));

      const usage = await platform(() => second.usage(s.tenantId));
      expect(usage.apiCalls.today).toBe(5);
    });

    it('in monitor mode the same traffic is only counted', () => {
      const tenant = { id: s.tenantId, maxApiCallsPerDay: 1 };
      const monitor = instance('monitor');
      expect(() => {
        for (let i = 0; i < 5; i++) monitor.recordApiCall(tenant);
      }).not.toThrow();
    });

    it("requests through the app are counted against the caller's school", async () => {
      const quotas = t.app.get(QuotaService);
      const before = (await platform(() => quotas.usage(s.tenantId))).apiCalls.today;
      const token = await t.tokenFor(s.adminId, s.tenantId);
      for (let i = 0; i < 3; i++) expect((await t.request('GET', '/api/v1/auth/me', token)).status).toBe(200);
      const after = (await platform(() => quotas.usage(s.tenantId))).apiCalls.today;
      expect(after - before).toBe(3);
    });
  });
});
