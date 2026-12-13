import { HttpException, NotFoundException } from '@nestjs/common';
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
    academicTerm: {
      findMany: jest.fn().mockResolvedValue([
        { name: 'Term 1', startDate: new Date('2027-01-05'), endDate: new Date('2027-04-02') },
      ]),
    },
    siteImage: { findFirst: jest.fn().mockResolvedValue(null) },
    siteEnquiry: {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({ id: 'enq-1' }),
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

  describe('block-based content', () => {
    const IMG = '0b6f1d2e-3c4a-4b5c-8d9e-0f1a2b3c4d5e';
    const CONTENT = {
      version: 1,
      theme: { preset: 'friendly', primary: '#1f3a8a', secondary: '#a3e635' },
      showTermDates: true,
      news: [],
      events: [],
      pages: [
        {
          id: 'home',
          slug: '',
          title: 'Home',
          inNav: true,
          blocks: [{ id: 'c', type: 'campuses', variant: 'cards', props: { title: 'Campuses' } }],
        },
      ],
    };
    const withSite = (site: Record<string, unknown>) =>
      makePrisma({ ...SCHOOL_A, site: { ...SCHOOL_A.site, ...site } });

    it('is null while the school has published no block site', async () => {
      const { service } = build();
      const site = await service.getBySubdomain('sunrise');
      expect(site.content).toBeNull();
      expect(site.terms).toEqual([{ name: 'Term 1', startDate: '2027-01-05', endDate: '2027-04-02' }]);
    });

    it('is null (not an error) when the stored content is out of shape', async () => {
      const { service } = build(withSite({ liveContent: { ...CONTENT, version: 99 } }));
      await expect(service.getBySubdomain('sunrise')).resolves.toMatchObject({ content: null });
    });

    it('serves only the published copy, never the draft', async () => {
      const { service } = build(withSite({ liveContent: null, draftContent: CONTENT }));
      const site = await service.getBySubdomain('sunrise');
      expect(site.content).toBeNull();
      expect(JSON.stringify(site)).not.toContain('friendly');
    });

    it('returns live content and the data blocks need, whatever the legacy switches say', async () => {
      const prisma = withSite({
        liveContent: { ...CONTENT, injected: '<script>' },
        sections: { campuses: false, programmes: false, contact: false },
        whatsapp: '+254 700 000 001',
        officeHours: 'Mon–Fri 8–4',
        announcement: { text: 'Open day', link: { label: 'Book', to: 'javascript:x' } },
      });
      const { service } = build(prisma);
      const site = await service.getBySubdomain('sunrise');

      expect(site.content).toEqual(CONTENT);
      expect(prisma.campus.findMany).toHaveBeenCalled();
      expect(site.programmes.length).toBe(2);
      expect(site.contact).not.toBeNull();
      expect(site.whatsapp).toBe('+254 700 000 001');
      expect(site.officeHours).toBe('Mon–Fri 8–4');
      expect(site.announcement).toEqual({ text: 'Open day' });
      expect(prisma.academicTerm.findMany.mock.calls[0][0].where.academicYear).toEqual({ tenantId: 'tenant-a' });
    });

    describe('images', () => {
      it("404s for another school's image, looking it up for this school only", async () => {
        const { service, prisma, storage } = build();
        await expect(service.getImageUrl('sunrise', IMG)).rejects.toBeInstanceOf(NotFoundException);
        expect(prisma.siteImage.findFirst.mock.calls[0][0].where).toEqual({ id: IMG, tenantId: 'tenant-a' });
        expect(storage.presignDownload).not.toHaveBeenCalled();
      });

      it('signs the stored key of an image the school owns', async () => {
        const prisma = makePrisma();
        prisma.siteImage.findFirst.mockResolvedValue({ key: 'Gridlearnia/tenants/tenant-a/site/img-1.png' });
        const { service, storage } = build(prisma);
        await expect(service.getImageUrl('sunrise', IMG)).resolves.toMatchObject({ expiresInSeconds: 300 });
        expect(storage.presignDownload).toHaveBeenCalledWith('Gridlearnia/tenants/tenant-a/site/img-1.png');
      });

      it('404s for a malformed id without querying, and for a school that is not live', async () => {
        const { service, prisma } = build();
        await expect(service.getImageUrl('sunrise', '../logo')).rejects.toBeInstanceOf(NotFoundException);
        expect(prisma.siteImage.findFirst).not.toHaveBeenCalled();

        const hidden = build(makePrisma(null));
        await expect(hidden.service.getImageUrl('sunrise', IMG)).rejects.toBeInstanceOf(NotFoundException);
        expect(hidden.prisma.siteImage.findFirst).not.toHaveBeenCalled();
      });
    });

    describe('enquiries', () => {
      const ENQUIRY = {
        name: 'Jane Parent',
        email: 'jane@example.com',
        message: 'We would like to visit next week.',
      };

      it('stores a message for the resolved school and echoes nothing back', async () => {
        const { service, prisma } = build();
        const result = await service.createEnquiry('sunrise', { ...ENQUIRY, phone: '+254 700 000 002' });
        expect(result).toEqual({ received: true });
        expect(prisma.siteEnquiry.create.mock.calls[0][0].data).toEqual({
          tenantId: 'tenant-a',
          ...ENQUIRY,
          phone: '+254 700 000 002',
        });
      });

      it('pretends to accept a honeypot submission but saves nothing', async () => {
        const { service, prisma } = build();
        const result = await service.createEnquiry('sunrise', { ...ENQUIRY, website: 'http://spam.example' });
        expect(result).toEqual({ received: true });
        expect(prisma.siteEnquiry.create).not.toHaveBeenCalled();
        expect(prisma.siteEnquiry.count).not.toHaveBeenCalled();
      });

      it('404s for a school that is not live', async () => {
        const { service, prisma } = build(makePrisma(null));
        await expect(service.createEnquiry('hidden-school', ENQUIRY)).rejects.toBeInstanceOf(NotFoundException);
        expect(prisma.siteEnquiry.create).not.toHaveBeenCalled();
      });

      it('refuses with 429 once a school has 200 messages in 24 hours', async () => {
        const prisma = makePrisma();
        prisma.siteEnquiry.count.mockResolvedValue(200);
        const { service } = build(prisma);
        const error = await service.createEnquiry('sunrise', ENQUIRY).catch((e) => e);
        expect(error).toBeInstanceOf(HttpException);
        expect(error.getStatus()).toBe(429);
        expect(prisma.siteEnquiry.count.mock.calls[0][0].where.tenantId).toBe('tenant-a');
        expect(prisma.siteEnquiry.create).not.toHaveBeenCalled();
      });
    });
  });
});
