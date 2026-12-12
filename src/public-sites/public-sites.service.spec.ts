import { NotFoundException } from '@nestjs/common';
import { PublicSitesService } from './public-sites.service';

/**
 * Tenant-boundary tests for the anonymous landing-page API. Two schools exist
 * in these fixtures; every test asserts on what must NOT happen as much as on
 * what must.
 */
const SCHOOL_A = {
  id: 'tenant-a',
  name: 'Sunrise Academy',
  subdomain: 'sunrise',
  country: 'KE',
  locale: 'en',
  logoKey: 'Gridlearnia/branding/tenant-a/logo.png',
  // Fields that exist on Tenant but must never reach the public response:
  tier: 'ENTERPRISE',
  settings: { secret: true },
  maxUsers: 500,
  site: {
    id: 'site-a',
    tenantId: 'tenant-a',
    published: true,
    heroKey: 'Gridlearnia/tenants/tenant-a/site/hero-1.jpg',
    tagline: 'Rise and shine',
    motto: null,
    about: 'About Sunrise',
    foundedYear: 1998,
    brandPrimary: '#1f3a8a',
    brandSecondary: null,
    highlights: [{ title: 'Small classes', text: '25 per class', extra: 'drop me' }],
    admissionsOpen: true,
    admissionsNote: 'Apply now',
    publicEmail: 'info@sunrise.test',
    phone: '+254 700 000 000',
    address: 'Nairobi',
    website: null,
    socials: { facebook: 'https://facebook.com/sunrise', x: 'javascript:alert(1)' },
    sections: { campuses: false },
    updatedAt: new Date('2026-12-01'),
  },
};

function makePrisma(tenant: unknown = SCHOOL_A) {
  return {
    tenant: { findFirst: jest.fn().mockResolvedValue(tenant) },
    campus: { findMany: jest.fn().mockResolvedValue([]) },
    section: {
      findMany: jest.fn().mockResolvedValue([
        { name: 'Primary', order: 1, curriculum: { name: 'CBC' } },
        { name: 'primary ', order: 1, curriculum: null }, // same level, 2nd campus
        { name: 'Junior Secondary', order: 2, curriculum: null },
      ]),
    },
  };
}

function makeStorage() {
  return {
    isConfigured: true,
    presignDownload: jest
      .fn()
      .mockImplementation((key: string) =>
        Promise.resolve({ url: `https://signed/${key}`, expiresInSeconds: 300 }),
      ),
  };
}

const build = (prisma = makePrisma(), storage = makeStorage()) => ({
  prisma,
  storage,
  service: new PublicSitesService(prisma as never, storage as never),
});

describe('PublicSitesService', () => {
  it('only looks up live, published, non-deleted schools', async () => {
    const { service, prisma } = build();
    await service.getBySubdomain('Sunrise');

    expect(prisma.tenant.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          subdomain: 'sunrise',
          deletedAt: null,
          status: { in: ['ACTIVE', 'TRIAL'] },
          site: { is: { published: true } },
        },
      }),
    );
  });

  it('returns the same 404 for unknown, unpublished and suspended schools', async () => {
    const { service } = build(makePrisma(null));
    await expect(service.getBySubdomain('hidden-school')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('rejects malformed subdomains without querying the database', async () => {
    const { service, prisma } = build();
    for (const bad of ['', 'a', '../etc', 'sun rise', 'x'.repeat(80), '-bad-']) {
      await expect(service.getBySubdomain(bad)).rejects.toBeInstanceOf(NotFoundException);
    }
    expect(prisma.tenant.findFirst).not.toHaveBeenCalled();
  });

  it('never serves a reserved name, even if a school already holds it', async () => {
    const { service, prisma } = build();
    for (const reserved of ['www', 'admin', 'portal', 'billing']) {
      await expect(service.getBySubdomain(reserved)).rejects.toBeInstanceOf(NotFoundException);
    }
    expect(prisma.tenant.findFirst).not.toHaveBeenCalled();
  });

  it('exposes only allow-listed fields', async () => {
    const { service } = build();
    const site = await service.getBySubdomain('sunrise');
    const json = JSON.stringify(site);

    for (const leaked of ['tenant-a', 'site-a', 'ENTERPRISE', 'secret', 'maxUsers', 'logoKey', 'heroKey', 'Gridlearnia/']) {
      expect(json).not.toContain(leaked);
    }
    expect(site).not.toHaveProperty('id');
    expect(site.hasLogo).toBe(true);
    expect(site.hasHero).toBe(true);
  });

  it('cleans stored JSON: unknown keys and non-https links are dropped', async () => {
    const { service } = build();
    const site = await service.getBySubdomain('sunrise');
    expect(site.highlights).toEqual([{ title: 'Small classes', text: '25 per class' }]);
    expect(site.socials).toEqual({ facebook: 'https://facebook.com/sunrise' });
  });

  it('scopes every follow-up query to the resolved school only', async () => {
    const prisma = makePrisma({ ...SCHOOL_A, site: { ...SCHOOL_A.site, sections: {} } });
    const { service } = build(prisma);
    await service.getBySubdomain('sunrise');

    expect(prisma.campus.findMany.mock.calls[0][0].where.tenantId).toBe('tenant-a');
    expect(prisma.section.findMany.mock.calls[0][0].where.tenantId).toBe('tenant-a');
  });

  it('honours section switches: a hidden section is neither queried nor returned', async () => {
    const { service, prisma } = build();
    const site = await service.getBySubdomain('sunrise');
    expect(prisma.campus.findMany).not.toHaveBeenCalled();
    expect(site.campuses).toEqual([]);
    expect(site.sections.campuses).toBe(false);
  });

  it('lists each programme level once', async () => {
    const { service } = build();
    const site = await service.getBySubdomain('sunrise');
    expect(site.programmes.map((p) => p.name)).toEqual(['Primary', 'Junior Secondary']);
  });

  describe('assets', () => {
    it('signs the key stored for that school, never one from the request', async () => {
      const { service, storage } = build();
      await service.getAssetUrl('sunrise', 'hero');
      expect(storage.presignDownload).toHaveBeenCalledWith(SCHOOL_A.site.heroKey);
    });

    it('404s for a school that is not live', async () => {
      const { service, storage } = build(makePrisma(null));
      await expect(service.getAssetUrl('sunrise', 'logo')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(storage.presignDownload).not.toHaveBeenCalled();
    });

    it('404s when the school has no such image', async () => {
      const { service } = build(makePrisma({ ...SCHOOL_A, logoKey: null }));
      await expect(service.getAssetUrl('sunrise', 'logo')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
