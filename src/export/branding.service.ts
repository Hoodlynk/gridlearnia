import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { Branding } from './report.types';

/** Logos change rarely and every export needs one — cache the bytes briefly. */
const LOGO_CACHE_TTL_MS = 5 * 60 * 1000;
/** A logo larger than this is refused at upload; the guard here is belt-and-braces. */
const MAX_LOGO_BYTES = 2 * 1024 * 1024;

interface CachedLogo {
  bytes: Buffer | null;
  at: number;
}

/**
 * Resolves the school identity that heads every exported document.
 *
 * A missing or unreadable logo is never an error: the export still renders
 * with the school's name alone. A branding problem must not be able to stop a
 * bursar printing a fee statement.
 */
@Injectable()
export class BrandingService {
  private readonly logger = new Logger(BrandingService.name);
  private readonly logoCache = new Map<string, CachedLogo>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async forTenant(tenantId: string): Promise<Branding> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { name: true, subdomain: true, logoKey: true },
    });

    if (!tenant) {
      return { schoolName: 'School', logo: null };
    }

    return {
      schoolName: tenant.name,
      strapline: `${tenant.subdomain}.gridlearnia.com`,
      logo: tenant.logoKey ? await this.logoBytes(tenantId, tenant.logoKey) : null,
    };
  }

  /** Drop a school's cached logo — called when the logo is replaced or removed. */
  invalidate(tenantId: string): void {
    this.logoCache.delete(tenantId);
  }

  private async logoBytes(
    tenantId: string,
    key: string,
  ): Promise<Buffer | null> {
    const cached = this.logoCache.get(tenantId);
    if (cached && Date.now() - cached.at < LOGO_CACHE_TTL_MS) {
      return cached.bytes;
    }

    let bytes: Buffer | null = null;
    if (this.storage.isConfigured) {
      try {
        bytes = await this.storage.getObject(key, MAX_LOGO_BYTES);
      } catch (error) {
        this.logger.warn(
          `Could not load logo for tenant ${tenantId}: ${
            error instanceof Error ? error.message : error
          }`,
        );
      }
    }

    this.logoCache.set(tenantId, { bytes, at: Date.now() });
    return bytes;
  }
}
