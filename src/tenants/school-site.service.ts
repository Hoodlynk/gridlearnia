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

const ALLOWED_HERO_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
};

const isPng = (b: Buffer) =>
  b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
const isJpeg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const isWebp = (b: Buffer) =>
  b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP';

const MAGIC: Record<string, (b: Buffer) => boolean> = { png: isPng, jpg: isJpeg, webp: isWebp };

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
    const extension = ALLOWED_HERO_TYPES[file.mimeType.toLowerCase()];
    if (!extension) {
      throw new BadRequestException('The banner must be a PNG, JPEG or WebP image');
    }
    if (file.buffer.length === 0) throw new BadRequestException('The file is empty');
    if (file.buffer.length > MAX_HERO_BYTES) {
      throw new BadRequestException('The banner must be 5 MB or smaller');
    }
    if (!MAGIC[extension](file.buffer)) {
      throw new BadRequestException(`The file is not a valid ${extension.toUpperCase()} image`);
    }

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
    };
  }
}
