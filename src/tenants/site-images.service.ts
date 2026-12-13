import { randomBytes } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { QuotaService } from '../quotas/quota.service';
import { StorageService } from '../storage/storage.service';
import { MAX_SITE_IMAGE_BYTES } from './school-site.constants';
import { checkSiteImage } from './site-image-file';

const MAX_LISTED = 200;

const VIEW = { id: true, mimeType: true, bytes: true, createdAt: true } as const;

/**
 * Photos a school uploads for its website. Site content refers to them by id;
 * the storage key is built here, under the school's own prefix, and never
 * leaves the server (callers get short-lived signed URLs).
 *
 * Tenant isolation: every method takes the tenantId from the session and
 * every lookup is keyed on (id, tenantId), so another school's image id is
 * simply "not found".
 */
@Injectable()
export class SiteImagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly quotas: QuotaService,
  ) {}

  list(tenantId: string) {
    return this.prisma.siteImage.findMany({
      where: { tenantId },
      select: VIEW,
      orderBy: { createdAt: 'desc' },
      take: MAX_LISTED,
    });
  }

  async upload(tenantId: string, actorId: string, file: { buffer: Buffer; mimeType: string }) {
    const { ext, mimeType } = checkSiteImage(file, MAX_SITE_IMAGE_BYTES, 'The photo');
    await this.quotas.assertStorageAvailable(tenantId, file.buffer.length);

    const key = this.keyFor(tenantId, ext);
    await this.storage.putObject(key, file.buffer, mimeType);
    const image = await this.prisma.siteImage.create({
      data: { tenantId, key, mimeType, bytes: file.buffer.length },
      select: VIEW,
    });

    void this.audit.record({
      action: 'SCHOOL_SITE_IMAGE_UPLOADED',
      tenantId,
      actorId,
      resourceType: 'site_image',
      resourceId: image.id,
      metadata: { bytes: image.bytes, mimeType },
      summary: 'Website photo uploaded',
    });
    return image;
  }

  async url(tenantId: string, id: string) {
    const image = await this.prisma.siteImage.findFirst({
      where: { id, tenantId },
      select: { key: true },
    });
    if (!image) throw new NotFoundException('Image not found');
    return this.storage.presignDownload(image.key);
  }

  async remove(tenantId: string, actorId: string, id: string) {
    const image = await this.prisma.siteImage.findFirst({
      where: { id, tenantId },
      select: { id: true, key: true },
    });
    if (!image) throw new NotFoundException('Image not found');
    await this.prisma.siteImage.deleteMany({ where: { id: image.id, tenantId } });

    // Only a key under this school's own prefix is ever deleted.
    if (image.key.startsWith(this.prefixFor(tenantId))) {
      await this.storage.deleteObject(image.key);
      this.quotas.storageChanged(tenantId);
    }
    void this.audit.record({
      action: 'SCHOOL_SITE_IMAGE_DELETED',
      tenantId,
      actorId,
      resourceType: 'site_image',
      resourceId: image.id,
      summary: 'Website photo deleted',
    });
    return { deleted: true };
  }

  private prefixFor(tenantId: string): string {
    return `${this.storage.rootPrefix}/tenants/${tenantId}/site/`;
  }

  /** `<root>/tenants/<tenantId>/site/img-<ts>-<random>.<ext>` */
  keyFor(tenantId: string, ext: string): string {
    return `${this.prefixFor(tenantId)}img-${Date.now()}-${randomBytes(6).toString('hex')}.${ext}`;
  }
}
