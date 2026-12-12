import { BadRequestException, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { BrandingService as ExportBrandingService } from '../export/branding.service';
import { PrismaService } from '../prisma/prisma.service';
import { QuotaService } from '../quotas/quota.service';
import { StorageService } from '../storage/storage.service';

/**
 * Only formats a PDF can embed directly. Accepting SVG or WebP here would mean
 * a logo that renders on screen but silently vanishes from every export, which
 * is worse than refusing it at upload.
 */
const ALLOWED_LOGO_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
};

const MAX_LOGO_BYTES = 2 * 1024 * 1024;

/** Magic bytes, so a renamed .exe can't be stored as a logo. */
const isPng = (buffer: Buffer): boolean =>
  buffer.subarray(0, 8).equals(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
const isJpeg = (buffer: Buffer): boolean =>
  buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[buffer.length - 2] === 0xff;

@Injectable()
export class SchoolBrandingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly exportBranding: ExportBrandingService,
    private readonly audit: AuditService,
    private readonly quotas: QuotaService,
  ) {}

  async setLogo(
    tenantId: string,
    actorId: string,
    file: { buffer: Buffer; mimeType: string },
  ) {
    const extension = ALLOWED_LOGO_TYPES[file.mimeType.toLowerCase()];
    if (!extension) {
      throw new BadRequestException(
        'The logo must be a PNG or JPEG — those are the formats that can be embedded in exported PDFs',
      );
    }
    if (file.buffer.length === 0) {
      throw new BadRequestException('The file is empty');
    }
    if (file.buffer.length > MAX_LOGO_BYTES) {
      throw new BadRequestException('The logo must be 2 MB or smaller');
    }
    if (extension === 'png' ? !isPng(file.buffer) : !isJpeg(file.buffer)) {
      throw new BadRequestException(
        `The file is not a valid ${extension.toUpperCase()} image`,
      );
    }

    // Timestamped key: overwriting in place would leave every cached/presigned
    // URL pointing at the old image.
    await this.quotas.assertStorageAvailable(tenantId, file.buffer.length);
    const key = `${this.storage.tenantFolder(tenantId, 'branding')}logo-${Date.now()}.${extension}`;
    await this.storage.putObject(key, file.buffer, file.mimeType);

    const previous = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { logoKey: true },
    });

    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { logoKey: key },
    });
    this.exportBranding.invalidate(tenantId);
    await this.deleteOwnedLogo(tenantId, previous?.logoKey);

    void this.audit.record({
      action: 'SCHOOL_LOGO_UPDATED',
      tenantId,
      actorId,
      resourceType: 'tenant',
      resourceId: tenantId,
      metadata: { key, replaced: previous?.logoKey ?? null },
      summary: 'School logo updated',
    });

    return this.getLogo(tenantId);
  }

  async removeLogo(tenantId: string, actorId: string) {
    const previous = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { logoKey: true },
    });
    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { logoKey: null },
    });
    this.exportBranding.invalidate(tenantId);
    await this.deleteOwnedLogo(tenantId, previous?.logoKey);

    void this.audit.record({
      action: 'SCHOOL_LOGO_REMOVED',
      tenantId,
      actorId,
      resourceType: 'tenant',
      resourceId: tenantId,
      summary: 'School logo removed',
    });

    return { logoUrl: null, hasLogo: false };
  }

  /**
   * Delete a replaced logo so it stops counting against the school's
   * storage, but only a key under this school's own folders.
   */
  private async deleteOwnedLogo(tenantId: string, key: string | null | undefined) {
    if (key && this.storage.tenantPrefixes(tenantId).some((prefix) => key.startsWith(prefix))) {
      await this.storage.deleteObject(key);
      this.quotas.storageChanged(tenantId);
    }
  }

  /** A short-lived signed URL, matching how every other stored file is read. */
  async getLogo(tenantId: string) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { logoKey: true },
    });
    if (!tenant?.logoKey || !this.storage.isConfigured) {
      return { logoUrl: null, hasLogo: false };
    }

    const { url, expiresInSeconds } = await this.storage.presignDownload(
      tenant.logoKey,
    );
    return { logoUrl: url, hasLogo: true, expiresInSeconds };
  }
}
