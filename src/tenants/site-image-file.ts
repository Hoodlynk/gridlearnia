import { BadRequestException } from '@nestjs/common';

/** Photo formats a school site accepts, by declared MIME type. */
const ALLOWED: Record<string, { ext: string; mimeType: string }> = {
  'image/png': { ext: 'png', mimeType: 'image/png' },
  'image/jpeg': { ext: 'jpg', mimeType: 'image/jpeg' },
  'image/jpg': { ext: 'jpg', mimeType: 'image/jpeg' },
  'image/webp': { ext: 'webp', mimeType: 'image/webp' },
};

const isPng = (b: Buffer) =>
  b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
const isJpeg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const isWebp = (b: Buffer) =>
  b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP';

const MAGIC: Record<string, (b: Buffer) => boolean> = { png: isPng, jpg: isJpeg, webp: isWebp };

/**
 * Check an uploaded site photo: declared type allowed, size within limits,
 * and the bytes really are that format (a renamed SVG or HTML file is
 * refused). Returns the file extension and canonical MIME type to store.
 */
export function checkSiteImage(
  file: { buffer: Buffer; mimeType: string },
  maxBytes: number,
  what: string,
): { ext: string; mimeType: string } {
  const kind = ALLOWED[file.mimeType.toLowerCase()];
  if (!kind) throw new BadRequestException(`${what} must be a PNG, JPEG or WebP image`);
  if (file.buffer.length === 0) throw new BadRequestException('The file is empty');
  if (file.buffer.length > maxBytes) {
    throw new BadRequestException(`${what} must be ${maxBytes / (1024 * 1024)} MB or smaller`);
  }
  if (!MAGIC[kind.ext](file.buffer)) {
    throw new BadRequestException(`The file is not a valid ${kind.ext.toUpperCase()} image`);
  }
  return kind;
}
