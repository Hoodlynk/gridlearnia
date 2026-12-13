import { HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { TenantStatus } from '@prisma/client';
import { isReservedSubdomain, isValidSubdomain } from '../common/utils/subdomain';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  normaliseHighlights,
  normaliseSections,
  normaliseSocials,
} from '../tenants/school-site.constants';
import {
  normaliseAnnouncement,
  normaliseSiteContent,
  SiteContent,
} from '../tenants/site-content';
import {
  loadSiteCampuses,
  loadSiteProgrammes,
  loadSiteTerms,
} from '../tenants/site-live-data';
import { CreateSiteEnquiryDto } from './dto/create-site-enquiry.dto';

/** Only these schools have a public page. Suspension takes the page down. */
export const LIVE_TENANT_STATUSES: TenantStatus[] = [TenantStatus.ACTIVE, TenantStatus.TRIAL];

export type PublicSiteAsset = 'logo' | 'hero';

/** Contact-form messages one school accepts in any rolling 24 hours. */
export const MAX_ENQUIRIES_PER_DAY = 200;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Published block content, re-checked on the way out; out of shape → null. */
function readContent(value: unknown): SiteContent | null {
  if (value === null || value === undefined) return null;
  try {
    return normaliseSiteContent(value);
  } catch {
    return null;
  }
}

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
    const content = readContent(site.liveContent);
    // A block-based site decides itself which live data it shows; the
    // legacy page still honours its section switches.
    const withProgrammes = !!content || sections.programmes;
    const withCampuses = !!content || sections.campuses;
    // Blocks render admissions status and contact details (contact block,
    // footer) from these, so a block site always gets them.
    const withAdmissions = !!content || sections.admissions;
    const withContact = !!content || sections.contact;

    const [campuses, programmes, terms] = await Promise.all([
      withCampuses ? loadSiteCampuses(this.prisma, tenant.id) : Promise.resolve([]),
      withProgrammes ? loadSiteProgrammes(this.prisma, tenant.id) : Promise.resolve([]),
      loadSiteTerms(this.prisma, tenant.id),
    ]);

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
      admissions: withAdmissions
        ? { open: site.admissionsOpen, note: site.admissionsNote }
        : null,
      contact: withContact
        ? {
            email: site.publicEmail,
            phone: site.phone,
            address: site.address,
            website: site.website,
          }
        : null,
      socials: normaliseSocials(site.socials),
      programmes,
      campuses,
      sections,
      updatedAt: site.updatedAt,
      content,
      whatsapp: site.whatsapp,
      officeHours: site.officeHours,
      announcement: normaliseAnnouncement(site.announcement),
      terms,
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

  /** A short-lived URL for a photo that belongs to this live school. */
  async getImageUrl(subdomain: string, imageId: string) {
    const tenant = await this.findLiveTenant(subdomain);
    if (!UUID.test(imageId ?? '') || !this.storage.isConfigured) throw new NotFoundException('No image');
    const image = await this.prisma.siteImage.findFirst({
      where: { id: imageId, tenantId: tenant.id },
      select: { key: true },
    });
    if (!image) throw new NotFoundException('No image');
    return this.storage.presignDownload(image.key);
  }

  /**
   * Store a contact-form message for a live school. A filled-in honeypot
   * gets the same answer as a real message but nothing is saved. Each
   * school accepts at most MAX_ENQUIRIES_PER_DAY in any rolling 24 hours.
   */
  async createEnquiry(subdomain: string, dto: CreateSiteEnquiryDto): Promise<{ received: true }> {
    const tenant = await this.findLiveTenant(subdomain);
    if (typeof dto.website === 'string' && dto.website.trim() !== '') return { received: true };

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recent = await this.prisma.siteEnquiry.count({
      where: { tenantId: tenant.id, createdAt: { gte: since } },
    });
    if (recent >= MAX_ENQUIRIES_PER_DAY) {
      throw new HttpException(
        'This school is receiving too many messages right now. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    await this.prisma.siteEnquiry.create({
      data: {
        tenantId: tenant.id,
        name: dto.name.trim(),
        email: dto.email.trim(),
        phone: dto.phone?.trim() || null,
        message: dto.message.trim(),
      },
      select: { id: true },
    });
    return { received: true };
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
