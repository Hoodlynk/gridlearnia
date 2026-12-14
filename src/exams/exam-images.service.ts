import { randomBytes } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { PrismaService } from '../prisma/prisma.service';
import { QuotaService } from '../quotas/quota.service';
import { StorageService } from '../storage/storage.service';
import { checkSiteImage } from '../tenants/site-image-file';
import { openImage } from './paper-pdf';

export const MAX_EXAM_IMAGE_BYTES = 3 * 1024 * 1024;

/**
 * Diagrams and pictures used in questions. PNG or JPEG only: those are the
 * formats a PDF embeds directly, so every diagram that uploads also prints.
 */
@Injectable()
export class ExamImagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly quotas: QuotaService,
  ) {}

  async upload(tenantId: string, file: { buffer: Buffer; mimeType: string }) {
    const { ext, mimeType } = checkSiteImage(file, MAX_EXAM_IMAGE_BYTES, 'The diagram');
    if (ext === 'webp') throw new BadRequestException('The diagram must be a PNG or JPEG image');
    const size = imageSize(file.buffer);
    await this.quotas.assertStorageAvailable(tenantId, file.buffer.length);

    const key = `${this.storage.rootPrefix}/tenants/${tenantId}/exams/img-${Date.now()}-${randomBytes(6).toString('hex')}.${ext}`;
    await this.storage.putObject(key, file.buffer, mimeType);
    const image = await this.prisma.examImage.create({
      data: { tenantId, key, mimeType, bytes: file.buffer.length, ...size },
      select: { id: true, width: true, height: true },
    });
    const { url } = await this.storage.presignDownload(key);
    return { ...image, url };
  }

  async url(tenantId: string, id: string) {
    const image = await this.prisma.examImage.findFirst({
      where: { id, tenantId },
      select: { key: true },
    });
    if (!image) throw new NotFoundException('Diagram not found');
    return this.storage.presignDownload(image.key);
  }

  /** Signed URLs for several diagrams at once, for showing a question list. */
  async urls(tenantId: string, ids: string[]) {
    const images = await this.prisma.examImage.findMany({
      where: { tenantId, id: { in: ids.slice(0, 100) } },
      select: { id: true, key: true },
    });
    const entries = await Promise.all(
      images.map(async (i) => [i.id, (await this.storage.presignDownload(i.key)).url] as const),
    );
    return Object.fromEntries(entries);
  }

  /** The bytes of the diagrams a paper needs, keyed by id. Missing ones are left out. */
  async bytes(tenantId: string, ids: string[]): Promise<Map<string, Buffer>> {
    const out = new Map<string, Buffer>();
    if (ids.length === 0 || !this.storage.isConfigured) return out;
    const images = await this.prisma.examImage.findMany({
      where: { tenantId, id: { in: ids } },
      select: { id: true, key: true },
    });
    await Promise.all(
      images.map(async (i) => {
        const bytes = await this.storage.getObject(i.key, MAX_EXAM_IMAGE_BYTES).catch(() => null);
        if (bytes) out.set(i.id, bytes);
      }),
    );
    return out;
  }
}

/** Width and height, read the way the PDF will read it (and refused if it can't). */
function imageSize(buffer: Buffer): { width: number; height: number } {
  try {
    const image = openImage(new PDFDocument({ autoFirstPage: false }), buffer);
    return { width: image.width, height: image.height };
  } catch {
    throw new BadRequestException('This image could not be read. Save it again as PNG or JPEG.');
  }
}
