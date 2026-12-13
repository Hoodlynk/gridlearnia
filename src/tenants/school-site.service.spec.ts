import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SchoolSiteService } from './school-site.service';
import { SiteEnquiriesService } from './site-enquiries.service';
import { SiteImagesService } from './site-images.service';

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
      update: jest.fn().mockImplementation(({ data }) =>
        Promise.resolve({ id: 'site-x', ...existing, ...data }),
      ),
    },
    siteImage: { findMany: jest.fn().mockResolvedValue([]) },
    campus: { findMany: jest.fn().mockResolvedValue([]) },
    section: { findMany: jest.fn().mockResolvedValue([]) },
    academicTerm: {
      findMany: jest.fn().mockResolvedValue([
        { name: 'Term 1', startDate: new Date('2027-01-05'), endDate: new Date('2027-04-02') },
      ]),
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

  describe('block-based site', () => {
    const IMG = '0b6f1d2e-3c4a-4b5c-8d9e-0f1a2b3c4d5e';
    const content = (imageId?: string) => ({
      version: 1,
      theme: { preset: 'modern', primary: '#1F3A8A', secondary: '#a3e635' },
      showTermDates: false,
      news: [],
      events: [],
      pages: [
        {
          id: 'home',
          slug: '',
          title: 'Home',
          inNav: true,
          blocks: [
            {
              id: 'hero',
              type: 'hero',
              variant: 'centered',
              props: { title: 'Hi', image: { art: 'campus', alt: '', ...(imageId ? { imageId } : {}) } },
            },
          ],
        },
      ],
    });

    it("saves a draft only if every image is the school's own", async () => {
      const { service, prisma } = setup();
      // tenant-a owns no image with this id (it belongs to another school).
      await expect(service.saveDraft('tenant-a', content(IMG))).rejects.toThrow('Unknown image');
      expect(prisma.siteImage.findMany.mock.calls[0][0].where).toEqual({
        tenantId: 'tenant-a',
        id: { in: [IMG] },
      });
      expect(prisma.schoolSite.upsert).not.toHaveBeenCalled();
    });

    it('stores the normalised draft on the caller’s own row', async () => {
      const { service, prisma } = setup();
      prisma.siteImage.findMany.mockResolvedValue([{ id: IMG }]);
      const result = await service.saveDraft('tenant-a', { ...content(IMG), extra: 'drop me' });

      const call = prisma.schoolSite.upsert.mock.calls[0][0];
      expect(call.where).toEqual({ tenantId: 'tenant-a' });
      expect(call.update.draftContent).not.toHaveProperty('extra');
      expect(call.update.draftContent.theme.primary).toBe('#1f3a8a');
      expect(call.update.draftUpdatedAt).toBeInstanceOf(Date);
      expect(result).toEqual({ draftUpdatedAt: expect.any(Date), hasUnpublishedChanges: true });
    });

    it('rejects invalid content with a readable path', async () => {
      const { service } = setup();
      const bad = content();
      (bad.pages[0].blocks[0].props as { title: string }).title = 'x'.repeat(200);
      await expect(service.saveDraft('tenant-a', bad)).rejects.toThrow(
        'pages[0].blocks[0].props.title: too long',
      );
    });

    it('publish copies the draft to live, puts the page online and audits it', async () => {
      const draft = content();
      const { service, prisma, audit } = setup({ published: false, draftContent: draft, sections: {} });
      const view = await service.publish('tenant-a', 'user-1');

      const call = prisma.schoolSite.update.mock.calls[0][0];
      expect(call.where).toEqual({ tenantId: 'tenant-a' });
      expect(call.data.liveContent).toEqual({ ...draft, theme: { ...draft.theme, primary: '#1f3a8a' } });
      expect(call.data.published).toBe(true);
      expect(call.data.publishedAt).toBeInstanceOf(Date);
      expect(call.data.contentPublishedAt).toBeInstanceOf(Date);
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'SCHOOL_SITE_PUBLISHED', tenantId: 'tenant-a' }),
      );
      expect(view.hasUnpublishedChanges).toBe(false);
      expect(view.liveContent).toEqual(call.data.liveContent);
    });

    it('publish refuses when there is no draft', async () => {
      const { service, prisma } = setup({ published: true, draftContent: null, sections: {} });
      await expect(service.publish('tenant-a', 'user-1')).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.schoolSite.update).not.toHaveBeenCalled();
    });

    it('discard puts the live content back in the draft', async () => {
      const live = content();
      const publishedAt = new Date('2026-12-01');
      const { service, prisma } = setup({
        draftContent: { changed: true },
        liveContent: live,
        contentPublishedAt: publishedAt,
        sections: {},
      });
      await service.discardDraft('tenant-a');
      const { update, where } = prisma.schoolSite.upsert.mock.calls[0][0];
      expect(where).toEqual({ tenantId: 'tenant-a' });
      expect(update.draftContent).toBe(live);
      expect(update.draftUpdatedAt).toBe(publishedAt);
    });

    it('discard with nothing live clears the draft', async () => {
      const { service, prisma } = setup({ draftContent: { changed: true }, liveContent: null, sections: {} });
      await service.discardDraft('tenant-a');
      expect(prisma.schoolSite.upsert.mock.calls[0][0].update.draftContent).toBe(Prisma.DbNull);
    });

    it('the view keeps `live` (online) and adds content, flags and live data', async () => {
      const { service, prisma } = setup({
        published: true,
        sections: {},
        draftContent: content(),
        liveContent: content(),
        draftUpdatedAt: new Date('2026-12-02'),
        contentPublishedAt: new Date('2026-12-01'),
        announcement: { text: 'Open day', bogus: true },
      });
      const view = await service.get('tenant-a');
      expect(view.live).toBe(true);
      expect(view.draft).toEqual(content());
      expect(view.liveContent).toEqual(content());
      expect(view.hasUnpublishedChanges).toBe(true);
      expect(view.announcement).toEqual({ text: 'Open day' });
      expect(view.liveData.terms).toEqual([
        { name: 'Term 1', startDate: '2027-01-05', endDate: '2027-04-02' },
      ]);
      expect(prisma.academicTerm.findMany.mock.calls[0][0].where.academicYear).toEqual({
        tenantId: 'tenant-a',
      });
      expect(prisma.campus.findMany.mock.calls[0][0].where.tenantId).toBe('tenant-a');
    });

    it('stores whatsapp/office hours trimmed and clears the announcement on null', async () => {
      const { service, prisma } = setup();
      await service.update('tenant-a', 'user-1', {
        whatsapp: ' +254 700 000 000 ',
        officeHours: ' Mon–Fri ',
        announcement: null,
      });
      const { update } = prisma.schoolSite.upsert.mock.calls[0][0];
      expect(update.whatsapp).toBe('+254 700 000 000');
      expect(update.officeHours).toBe('Mon–Fri');
      expect(update.announcement).toBe(Prisma.DbNull);
    });
  });
});

describe('SiteImagesService', () => {
  function images(found: Record<string, unknown> | null = null) {
    const prisma = {
      siteImage: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(found),
        create: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({ id: 'img-1', mimeType: data.mimeType, bytes: data.bytes, createdAt: new Date() }),
        ),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const storage = {
      rootPrefix: 'Gridlearnia',
      putObject: jest.fn().mockResolvedValue(undefined),
      deleteObject: jest.fn().mockResolvedValue(undefined),
      presignDownload: jest.fn().mockResolvedValue({ url: 'https://signed', expiresInSeconds: 300 }),
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const quotas = { assertStorageAvailable: jest.fn().mockResolvedValue(undefined), storageChanged: jest.fn() };
    const service = new SiteImagesService(prisma as never, storage as never, audit as never, quotas as never);
    return { prisma, storage, quotas, service };
  }

  it('stores uploads under the school’s own prefix after a quota check', async () => {
    const { service, storage, prisma, quotas } = images();
    const view = await service.upload('tenant-a', 'user-1', { buffer: JPEG, mimeType: 'image/jpg' });

    expect(quotas.assertStorageAvailable).toHaveBeenCalledWith('tenant-a', JPEG.length);
    const key: string = storage.putObject.mock.calls[0][0];
    expect(key).toMatch(/^Gridlearnia\/tenants\/tenant-a\/site\/img-\d+-[0-9a-f]{12}\.jpg$/);
    expect(prisma.siteImage.create.mock.calls[0][0].data).toMatchObject({
      tenantId: 'tenant-a',
      key,
      mimeType: 'image/jpeg',
    });
    expect(view).not.toHaveProperty('key');
  });

  it('refuses a file whose bytes do not match its type', async () => {
    const { service, storage } = images();
    await expect(
      service.upload('tenant-a', 'user-1', { buffer: PNG, mimeType: 'image/webp' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it("404s for another school's image id", async () => {
    const { service, prisma, storage } = images(null);
    await expect(service.url('tenant-a', 'img-of-b')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.siteImage.findFirst.mock.calls[0][0].where).toEqual({ id: 'img-of-b', tenantId: 'tenant-a' });
    expect(storage.presignDownload).not.toHaveBeenCalled();
  });

  it('never deletes an object outside the school’s prefix', async () => {
    const { service, storage, prisma } = images({ id: 'img-1', key: 'Gridlearnia/tenants/tenant-b/site/img-1.png' });
    await service.remove('tenant-a', 'user-1', 'img-1');
    expect(prisma.siteImage.deleteMany.mock.calls[0][0].where).toEqual({ id: 'img-1', tenantId: 'tenant-a' });
    expect(storage.deleteObject).not.toHaveBeenCalled();
  });

  it('deletes its own object and refreshes the quota', async () => {
    const key = 'Gridlearnia/tenants/tenant-a/site/img-1.png';
    const { service, storage, quotas } = images({ id: 'img-1', key });
    await service.remove('tenant-a', 'user-1', 'img-1');
    expect(storage.deleteObject).toHaveBeenCalledWith(key);
    expect(quotas.storageChanged).toHaveBeenCalledWith('tenant-a');
  });
});

describe('SiteEnquiriesService', () => {
  function enquiries(found: Record<string, unknown> | null = null) {
    const prisma = {
      siteEnquiry: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(2),
        findFirst: jest.fn().mockResolvedValue(found),
        update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'enq-1', ...data })),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    return { prisma, service: new SiteEnquiriesService(prisma as never) };
  }

  it('lists only the school’s own enquiries, with the NEW count', async () => {
    const { service, prisma } = enquiries();
    const result = await service.list('tenant-a', 'HANDLED' as never);
    expect(prisma.siteEnquiry.findMany.mock.calls[0][0].where).toEqual({ tenantId: 'tenant-a', status: 'HANDLED' });
    expect(prisma.siteEnquiry.count.mock.calls[0][0].where).toEqual({ tenantId: 'tenant-a', status: 'NEW' });
    expect(result).toEqual({ items: [], newCount: 2 });
  });

  it('stamps handledAt when handled and clears it when reopened', async () => {
    const { service, prisma } = enquiries({ id: 'enq-1', status: 'NEW', handledAt: null });
    await service.setStatus('tenant-a', 'enq-1', 'HANDLED' as never);
    expect(prisma.siteEnquiry.update.mock.calls[0][0].data.handledAt).toBeInstanceOf(Date);
    await service.setStatus('tenant-a', 'enq-1', 'NEW' as never);
    expect(prisma.siteEnquiry.update.mock.calls[1][0].data.handledAt).toBeNull();
  });

  it("404s for another school's enquiry", async () => {
    const { service, prisma } = enquiries(null);
    await expect(service.setStatus('tenant-a', 'enq-b', 'HANDLED' as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.remove('tenant-a', 'enq-b')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.siteEnquiry.deleteMany.mock.calls[0][0].where).toEqual({ id: 'enq-b', tenantId: 'tenant-a' });
    expect(prisma.siteEnquiry.update).not.toHaveBeenCalled();
  });
});
