import { FastifyReply } from 'fastify';
import { BadRequestException } from '@nestjs/common';
import { ExportFormat } from './report.types';
import { RenderedExport } from './export.service';

/** Reject anything that isn't a format we render, rather than silently CSVing. */
export function parseFormat(raw?: string): ExportFormat {
  const format = (raw ?? 'csv').toLowerCase();
  if (format !== 'csv' && format !== 'pdf') {
    throw new BadRequestException(`Unsupported format "${raw}" — use csv or pdf`);
  }
  return format;
}

/**
 * Send a rendered export as a download.
 *
 * The filename is sanitized because it ends up inside a Content-Disposition
 * header, where a stray quote or newline would let a school-supplied name
 * (their own school name reaches these) break the header apart.
 */
export function sendExport(reply: FastifyReply, file: RenderedExport): FastifyReply {
  const safeName = file.fileName.replace(/[^\w.\- ]/g, '_');
  return reply
    .header('content-type', file.contentType)
    .header('content-disposition', `attachment; filename="${safeName}"`)
    .header('content-length', String(file.buffer.length))
    .header('cache-control', 'no-store')
    .send(file.buffer);
}
