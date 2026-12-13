import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma, SchoolSite } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { QuotaService } from '../quotas/quota.service';
import { StorageService } from '../storage/storage.service';
import { UpdateSchoolSiteDto } from './dto/update-school-site.dto';
import {
  MAX_HERO_BYTES,
  normaliseHighlights,
  normaliseSections,
  normaliseSocials,
} from './school-site.constants';
import { collectImageIds, normaliseAnnouncement, normaliseSiteContent } from './site-content';
import { checkSiteImage } from './site-image-file';
import { loadSiteLiveData } from './site-live-data';

/** Scalar fields copied straight from the DTO: undefined = untouched, null = cleared. */
const SCALAR_FIELDS = [
  'tagline',
  'motto',
  'about',
  'foundedYear',
  'brandPrimary',
  'brandSecondary',
  'admissionsOpen',
  'admissionsNote',
  'publicEmail',
  'phone',
  'address',
  'website',
  'whatsapp',
  'officeHours',
] as const;

/**
 * A school admin's view of their own landing page.
 *
 * Tenant isolation: every method takes the tenantId the guards resolved from
 * the caller's session (@CurrentTenant), and every query is keyed on it. No
 * method accepts a site id, a storage key, or a tenantId from the request.
 */
@Injectable()
export class SchoolSiteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly quotas: QuotaService,
  ) {}

  async get(tenantId: string) {
    const site = await this.prisma.schoolSite.findUnique({ where: { tenantId } });
    return this.toView(tenantId, site);
  }

  async update(tenantId: string, actorId: string, dto: UpdateSchoolSiteDto) {
    const data: Prisma.SchoolSiteUncheckedUpdateInput = {};
    for (const field of SCALAR_FIELDS) {
      const value = dto[field];
      if (value === undefined) continue;
      (data as Record<string, unknown>)[field] =
        typeof value === 'string' ? value.trim() || null : value;
    }
    if (dto.brandPrimary) data.brandPrimary = dto.brandPrimary.toLowerCase();
    if (dto.brandSecondary) data.brandSecondary = dto.brandSecondary.toLowerCase();
    if (dto.highlights !== undefined) {
      data.highlights = normaliseHighlights(
        dto.highlights.map((h) => ({ title: h.title.trim(), text: h.text.trim() })),
      ) as unknown as Prisma.InputJsonValue;
    }
    if (dto.socials !== undefined) {
      data.socials = normaliseSocials(dto.socials) as Prisma.InputJsonValue;
    }
    if (dto.announcement !== undefined) {
      // Validated by the DTO; normalised again so only { text, link? } is stored.
      const announcement = normaliseAnnouncement(dto.announcement);
      data.announcement = announcement
        ? (announcement as unknown as Prisma.InputJsonValue)
        : Prisma.DbNull;
    }

    const existing = await this.prisma.schoolSite.findUnique({ where: { tenantId } });
    if (dto.sections !== undefined) {
      // Merge so a client that only knows some sections can't switch the rest off.
      data.sections = normaliseSections({
        ...normaliseSections(existing?.sections),
        ...dto.sections,
      }) as unknown as Prisma.InputJsonValue;
    }
    if (dto.published !== undefined) {
      data.published = dto.published;
      if (dto.published && !existing?.published) data.publishedAt = new Date();
    }

    const site = await this.prisma.schoolSite.upsert({
      where: { tenantId },
      create: { ...(data as Prisma.SchoolSiteUncheckedCreateInput), tenantId },
      update: data,
    });

    const publishChanged =
      dto.published !== undefined && dto.published !== (existing?.published ?? false);
    void this.audit.record({
      action: publishChanged
        ? site.published
          ? 'SCHOOL_SITE_PUBLISHED'
          : 'SCHOOL_SITE_UNPUBLISHED'
        : 'SCHOOL_SITE_UPDATED',
      tenantId,
      actorId,
      resourceType: 'school_site',
      resourceId: site.id,
      // Field names only: the values are public page copy, not worth duplicating.
      metadata: { fields: Object.keys(data) },
      summary: publishChanged
        ? `School landing page ${site.published ? 'published' : 'taken offline'}`
        : 'School landing page updated',
    });

    return this.toView(tenantId, site);
  }

  async setHero(
    tenantId: string,
    actorId: string,
    file: { buffer: Buffer; mimeType: string },
  ) {
    const { ext: extension } = checkSiteImage(file, MAX_HERO_BYTES, 'The banner');

    // The key is built here, under this tenant's own prefix, and never taken
    // from the client, so one school can't point its page at another's file.
    await this.quotas.assertStorageAvailable(tenantId, file.buffer.length);
    const key = this.heroKeyFor(tenantId, extension);
    await this.storage.putObject(key, file.buffer, file.mimeType);

    const previous = await this.prisma.schoolSite.findUnique({
      where: { tenantId },
      select: { heroKey: true },
    });
    const site = await this.prisma.schoolSite.upsert({
      where: { tenantId },
      create: { tenantId, heroKey: key },
      update: { heroKey: key },
    });

    void this.audit.record({
      action: 'SCHOOL_SITE_HERO_UPDATED',
      tenantId,
      actorId,
      resourceType: 'school_site',
      resourceId: site.id,
      metadata: { key, replaced: previous?.heroKey ?? null },
      summary: 'School landing page banner updated',
    });
    await this.deleteOwnedHero(tenantId, previous?.heroKey);

    return this.toView(tenantId, site);
  }

  async removeHero(tenantId: string, actorId: string) {
    const previous = await this.prisma.schoolSite.findUnique({
      where: { tenantId },
      select: { heroKey: true },
    });
    const site = await this.prisma.schoolSite.upsert({
      where: { tenantId },
      create: { tenantId },
      update: { heroKey: null },
    });
    void this.audit.record({
      action: 'SCHOOL_SITE_HERO_REMOVED',
      tenantId,
      actorId,
      resourceType: 'school_site',
      resourceId: site.id,
      summary: 'School landing page banner removed',
    });
    await this.deleteOwnedHero(tenantId, previous?.heroKey);
    return this.toView(tenantId, site);
  }

  // ── Block-based site: draft → publish ──────────────────────────────────────

  /**
   * The editor's autosave. The content is parsed through the allow-list and
   * every uploaded image it names must be one of this school's own. No audit
   * record: this runs every few seconds while someone types.
   */
  async saveDraft(tenantId: string, input: unknown) {
    const content = normaliseSiteContent(input);
    const imageIds = collectImageIds(content);
    if (imageIds.length > 0) {
      const owned = await this.prisma.siteImage.findMany({
        where: { tenantId, id: { in: imageIds } },
        select: { id: true },
      });
      if (owned.length !== imageIds.length) throw new BadRequestException('Unknown image');
    }

    const now = new Date();
    const draft = content as unknown as Prisma.InputJsonValue;
    const site = await this.prisma.schoolSite.upsert({
      where: { tenantId },
      create: { tenantId, draftContent: draft, draftUpdatedAt: now },
      update: { draftContent: draft, draftUpdatedAt: now },
    });
    return {
      draftUpdatedAt: site.draftUpdatedAt,
      hasUnpublishedChanges: hasUnpublishedChanges(site),
    };
  }

  /** Make the draft the live site (and put the page online). */
  async publish(tenantId: string, actorId: string) {
    const existing = await this.prisma.schoolSite.findUnique({ where: { tenantId } });
    if (!existing?.draftContent) throw new BadRequestException('There is no draft to publish');
    // Re-checked so a row edited by hand can never reach the public page.
    const content = normaliseSiteContent(existing.draftContent) as unknown as Prisma.InputJsonValue;

    const now = new Date();
    const site = await this.prisma.schoolSite.update({
      where: { tenantId },
      data: {
        liveContent: content,
        contentPublishedAt: now,
        published: true,
        ...(!existing.published || !existing.publishedAt ? { publishedAt: now } : {}),
      },
    });

    void this.audit.record({
      action: 'SCHOOL_SITE_PUBLISHED',
      tenantId,
      actorId,
      resourceType: 'school_site',
      resourceId: site.id,
      metadata: { pages: (existing.draftContent as { pages?: unknown[] }).pages?.length ?? 0 },
      summary: 'School website published',
    });
    return this.toView(tenantId, site);
  }

  /** Throw the draft away: the editor goes back to what is live (or nothing). */
  async discardDraft(tenantId: string) {
    const existing = await this.prisma.schoolSite.findUnique({ where: { tenantId } });
    const data = {
      draftContent: existing?.liveContent
        ? (existing.liveContent as Prisma.InputJsonValue)
        : Prisma.DbNull,
      draftUpdatedAt: existing?.contentPublishedAt ?? null,
    };
    const site = await this.prisma.schoolSite.upsert({
      where: { tenantId },
      create: { tenantId, ...data },
      update: data,
    });
    return this.toView(tenantId, site);
  }

  /**
   * Remove a replaced banner so it can't be fetched later. Only a key under
   * this school's own prefix is ever deleted, even if the column held
   * something else.
   */
  private async deleteOwnedHero(tenantId: string, key: string | null | undefined) {
    if (key && key.startsWith(this.heroPrefixFor(tenantId))) {
      await this.storage.deleteObject(key);
      this.quotas.storageChanged(tenantId);
    }
  }

  private heroPrefixFor(tenantId: string): string {
    return `${this.storage.rootPrefix}/tenants/${tenantId}/site/`;
  }

  /** `<root>/tenants/<tenantId>/site/hero-<ts>.<ext>`: one prefix per school. */
  heroKeyFor(tenantId: string, extension: string): string {
    return `${this.heroPrefixFor(tenantId)}hero-${Date.now()}.${extension}`;
  }

  private async toView(tenantId: string, site: SchoolSite | null) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { name: true, subdomain: true, status: true, logoKey: true },
    });

    let heroUrl: string | null = null;
    if (site?.heroKey && this.storage.isConfigured) {
      heroUrl = (await this.storage.presignDownload(site.heroKey)).url;
    }

    return {
      subdomain: tenant?.subdomain ?? null,
      schoolName: tenant?.name ?? null,
      // Published but the school is suspended/cancelled → still offline.
      live: !!site?.published && (tenant?.status === 'ACTIVE' || tenant?.status === 'TRIAL'),
      published: site?.published ?? false,
      publishedAt: site?.publishedAt ?? null,
      tagline: site?.tagline ?? null,
      motto: site?.motto ?? null,
      about: site?.about ?? null,
      foundedYear: site?.foundedYear ?? null,
      brandPrimary: site?.brandPrimary ?? null,
      brandSecondary: site?.brandSecondary ?? null,
      hasHero: !!site?.heroKey,
      heroUrl,
      hasLogo: !!tenant?.logoKey,
      highlights: normaliseHighlights(site?.highlights),
      admissionsOpen: site?.admissionsOpen ?? false,
      admissionsNote: site?.admissionsNote ?? null,
      publicEmail: site?.publicEmail ?? null,
      phone: site?.phone ?? null,
      address: site?.address ?? null,
      website: site?.website ?? null,
      socials: normaliseSocials(site?.socials),
      sections: normaliseSections(site?.sections),
      updatedAt: site?.updatedAt ?? null,
      // Block-based site
      draft: site?.draftContent ?? null,
      liveContent: site?.liveContent ?? null,
      draftUpdatedAt: site?.draftUpdatedAt ?? null,
      contentPublishedAt: site?.contentPublishedAt ?? null,
      hasUnpublishedChanges: hasUnpublishedChanges(site),
      whatsapp: site?.whatsapp ?? null,
      officeHours: site?.officeHours ?? null,
      announcement: normaliseAnnouncement(site?.announcement),
      liveData: await loadSiteLiveData(this.prisma, tenantId),
    };
  }
}

/** A draft exists that differs from (or was saved after) what is live. */
export function hasUnpublishedChanges(
  site: Pick<SchoolSite, 'draftContent' | 'liveContent' | 'draftUpdatedAt' | 'contentPublishedAt'> | null,
): boolean {
  if (!site?.draftContent) return false;
  if (!site.liveContent || !site.contentPublishedAt) return true;
  return !!site.draftUpdatedAt && site.draftUpdatedAt.getTime() > site.contentPublishedAt.getTime();
}
