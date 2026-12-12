import { BadRequestException } from '@nestjs/common';
import { SchoolSiteService } from './school-site.service';

/**
 * Tenant-boundary tests for the admin side of school landing pages. The
 * tenantId argument stands for the one guards derived from the session; these
 * tests prove nothing else can steer a write to a different school.
 */
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32),
]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);

function setup(existing: Record<string, unknown> | null = null, status = 'ACTIVE') {
  const prisma = {
    schoolSite: {
      findUnique: jest.fn().mockResolvedValue(existing),
      upsert: jest.fn().mockImplementation(({ create, update }) =>
        Promise.resolve({ id: 'site-x', ...(existing ?? create), ...update }),
      ),
    },
    tenant: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ name: 'Sunrise', subdomain: 'sunrise', status, logoKey: null }),
    },
  };
  const storage = {
    rootPrefix: 'Gridlearnia',
    isConfigured: true,
    putObject: jest.fn().mockResolvedValue(undefined),
    deleteObject: jest.fn().mockResolvedValue(undefined),
    presignDownload: jest.fn().mockResolvedValue({ url: 'https://signed', expiresInSeconds: 300 }),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const quotas = {
    assertStorageAvailable: jest.fn().mockResolvedValue(undefined),
    storageChanged: jest.fn(),
  };
  const service = new SchoolSiteService(
    prisma as never,
    storage as never,
    audit as never,
    quotas as never,
  );
  return { prisma, storage, audit, quotas, service };
}

describe('SchoolSiteService', () => {
  it("writes only to the caller's own school", async () => {
    const { service, prisma } = setup();
    await service.update('tenant-a', 'user-1', { tagline: 'Hello' });

    const call = prisma.schoolSite.upsert.mock.calls[0][0];
    expect(call.where).toEqual({ tenantId: 'tenant-a' });
    expect(call.create.tenantId).toBe('tenant-a');
    expect(call.update).not.toHaveProperty('tenantId');
  });

  it('ignores a smuggled tenantId in the payload', async () => {
    const { service, prisma } = setup();
    // ValidationPipe (forbidNonWhitelisted) rejects this at the edge; the
    // service must not rely on that.
    await service.update('tenant-a', 'user-1', { tenantId: 'tenant-b', tagline: 'x' } as never);

    const call = prisma.schoolSite.upsert.mock.calls[0][0];
    expect(JSON.stringify(call)).not.toContain('tenant-b');
  });

  it('stores the banner under the school’s own storage prefix', async () => {
    const { service, storage, prisma } = setup();
    await service.setHero('tenant-a', 'user-1', { buffer: PNG, mimeType: 'image/png' });

    const key: string = storage.putObject.mock.calls[0][0];
    expect(key).toMatch(/^Gridlearnia\/tenants\/tenant-a\/site\/hero-\d+\.png$/);
    expect(prisma.schoolSite.upsert.mock.calls[0][0].where).toEqual({ tenantId: 'tenant-a' });
  });

  it('refuses a file whose bytes do not match its declared type', async () => {
    const { service, storage } = setup();
    await expect(
      service.setHero('tenant-a', 'user-1', { buffer: JPEG, mimeType: 'image/png' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.setHero('tenant-a', 'user-1', { buffer: PNG, mimeType: 'image/svg+xml' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it('merges section switches instead of resetting the ones not sent', async () => {
    const { service, prisma } = setup({ published: false, sections: { campuses: false } });
    await service.update('tenant-a', 'user-1', { sections: { contact: false } });

    const { sections } = prisma.schoolSite.upsert.mock.calls[0][0].update;
    expect(sections).toMatchObject({ campuses: false, contact: false, about: true });
  });

  it('stamps publishedAt the first time a page goes live and audits it', async () => {
    const { service, prisma, audit } = setup({ published: false, sections: {} });
    await service.update('tenant-a', 'user-1', { published: true });

    expect(prisma.schoolSite.upsert.mock.calls[0][0].update.publishedAt).toBeInstanceOf(Date);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SCHOOL_SITE_PUBLISHED', tenantId: 'tenant-a' }),
    );
  });

  it('reports a published page as offline while the school is suspended', async () => {
    const { service } = setup({ published: true, sections: {} }, 'SUSPENDED');
    const view = await service.get('tenant-a');
    expect(view.published).toBe(true);
    expect(view.live).toBe(false);
  });

  it('clears a field on null and trims text', async () => {
    const { service, prisma } = setup();
    await service.update('tenant-a', 'user-1', { motto: null, tagline: '  Hi  ' });
    const { update } = prisma.schoolSite.upsert.mock.calls[0][0];
    expect(update.motto).toBeNull();
    expect(update.tagline).toBe('Hi');
  });

  it('deletes the replaced banner when it is under the school’s own prefix', async () => {
    const old = 'Gridlearnia/tenants/tenant-a/site/hero-1.png';
    const { service, storage } = setup({ heroKey: old, sections: {} });
    await service.setHero('tenant-a', 'user-1', { buffer: PNG, mimeType: 'image/png' });
    expect(storage.deleteObject).toHaveBeenCalledWith(old);
  });

  it('never deletes a key outside the school’s prefix, even if the row holds one', async () => {
    const { service, storage } = setup({
      heroKey: 'Gridlearnia/tenants/tenant-b/site/hero-1.png',
      sections: {},
    });
    await service.removeHero('tenant-a', 'user-1');
    expect(storage.deleteObject).not.toHaveBeenCalled();
  });
});
