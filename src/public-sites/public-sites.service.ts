import { Injectable, NotFoundException } from '@nestjs/common';
import { CampusStatus, TenantStatus } from '@prisma/client';
import { isReservedSubdomain, isValidSubdomain } from '../common/utils/subdomain';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  normaliseHighlights,
  normaliseSections,
  normaliseSocials,
} from '../tenants/school-site.constants';

/** Only these schools have a public page. Suspension takes the page down. */
export const LIVE_TENANT_STATUSES: TenantStatus[] = [TenantStatus.ACTIVE, TenantStatus.TRIAL];

export type PublicSiteAsset = 'logo' | 'hero';

/**
 * The anonymous read side of school landing pages.
 *
 * Isolation rules this service keeps:
 *  - A school is found by subdomain only if it is live (not deleted, ACTIVE or
 *    TRIAL) and its site is published; otherwise it is a plain 404, so the
 *    response never reveals whether an unpublished or suspended school exists.
 *  - Everything read after that is keyed on the tenant id found here, never on
 *    anything else from the request.
 *  - The response is built field by field (an allow-list). Adding a column to
 *    Tenant or SchoolSite never makes it public by accident.
 *  - Asset requests resolve the storage key from the database; a caller can
 *    name a school and an asset kind, never a key.
 */
@Injectable()
export class PublicSitesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async getBySubdomain(subdomain: string) {
    const tenant = await this.findLiveTenant(subdomain);
    const site = tenant.site!;
    const sections = normaliseSections(site.sections);

    const [campuses, programmes] = await Promise.all([
      sections.campuses
        ? this.prisma.campus.findMany({
            where: { tenantId: tenant.id, status: CampusStatus.ACTIVE, deletedAt: null },
            select: { name: true, address: true, phone: true, isMain: true },
            orderBy: [{ isMain: 'desc' }, { name: 'asc' }],
          })
        : Promise.resolve([]),
      sections.programmes
        ? this.prisma.section.findMany({
            where: { tenantId: tenant.id, deletedAt: null },
            select: { name: true, order: true, curriculum: { select: { name: true } } },
            orderBy: [{ order: 'asc' }, { name: 'asc' }],
          })
        : Promise.resolve([]),
    ]);

    // A section exists once per campus; the public page lists each level once.
    const seen = new Set<string>();
    const uniqueProgrammes = programmes
      .filter((p) => {
        const key = p.name.trim().toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((p) => ({ name: p.name, curriculum: p.curriculum?.name ?? null }));

    return {
      subdomain: tenant.subdomain,
      name: tenant.name,
      country: tenant.country,
      locale: tenant.locale,
      hasLogo: !!tenant.logoKey,
      hasHero: !!site.heroKey,
      tagline: site.tagline,
      motto: site.motto,
      about: sections.about ? site.about : null,
      foundedYear: site.foundedYear,
      brandPrimary: site.brandPrimary,
      brandSecondary: site.brandSecondary,
      highlights: sections.highlights ? normaliseHighlights(site.highlights) : [],
      admissions: sections.admissions
        ? { open: site.admissionsOpen, note: site.admissionsNote }
        : null,
      contact: sections.contact
        ? {
            email: site.publicEmail,
            phone: site.phone,
            address: site.address,
            website: site.website,
          }
        : null,
      socials: normaliseSocials(site.socials),
      programmes: uniqueProgrammes,
      campuses,
      sections,
      updatedAt: site.updatedAt,
    };
  }

  /** A fresh short-lived URL for a published school's logo or banner. */
  async getAssetUrl(subdomain: string, asset: PublicSiteAsset) {
    const tenant = await this.findLiveTenant(subdomain);
    const key = asset === 'logo' ? tenant.logoKey : tenant.site?.heroKey;
    if (!key || !this.storage.isConfigured) {
      throw new NotFoundException('No image');
    }
    return this.storage.presignDownload(key);
  }

  private async findLiveTenant(subdomain: string) {
    const normalised = (subdomain ?? '').toLowerCase();
    // A reserved name held from before the list existed still never serves a page.
    if (!isValidSubdomain(normalised) || isReservedSubdomain(normalised)) throw this.notFound();

    const tenant = await this.prisma.tenant.findFirst({
      where: {
        subdomain: normalised,
        deletedAt: null,
        status: { in: LIVE_TENANT_STATUSES },
        site: { is: { published: true } },
      },
      select: {
        id: true,
        name: true,
        subdomain: true,
        country: true,
        locale: true,
        logoKey: true,
        site: true,
      },
    });
    if (!tenant?.site) throw this.notFound();
    return tenant;
  }

  private notFound() {
    return new NotFoundException('School site not found');
  }
}
