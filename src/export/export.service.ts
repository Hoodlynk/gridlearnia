import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { BrandingService } from './branding.service';
import { Branding, ExportFormat, ReportSpec } from './report.types';

/** Charcoal + lime, matching the email templates and the frontend tokens. */
const COLORS = {
  charcoal: '#1f2937',
  secondary: '#4b5563',
  muted: '#6b7280',
  edge: '#e5e7eb',
  zebra: '#f9fafb',
  accent: '#a3e635',
};

const PAGE_MARGIN = 40;
const HEADER_HEIGHT = 76;
const FOOTER_HEIGHT = 34;
const ROW_HEIGHT = 20;
const HEADER_ROW_HEIGHT = 24;
const LOGO_BOX = 40;

export interface RenderedExport {
  buffer: Buffer;
  fileName: string;
  contentType: string;
}

/**
 * Turns a {@link ReportSpec} into a downloadable file.
 *
 * Both formats carry the school's identity, but only the PDF is a *document* —
 * CSV is a data interchange format that a spreadsheet must be able to parse, so
 * its branding lives in two comment-style preamble lines rather than a layout.
 * Every PDF page gets the school header and the "Powered by GridLearnia"
 * footer, so a page separated from its report is still attributable.
 */
@Injectable()
export class ExportService {
  constructor(private readonly branding: BrandingService) {}

  async render<Row>(
    tenantId: string,
    format: ExportFormat,
    spec: ReportSpec<Row>,
  ): Promise<RenderedExport> {
    const brand = await this.branding.forTenant(tenantId);
    return format === 'pdf'
      ? { ...(await this.renderPdf(brand, spec)), contentType: 'application/pdf' }
      : { ...this.renderCsv(brand, spec), contentType: 'text/csv; charset=utf-8' };
  }

  // ------------------------------------------------------------------- CSV

  private renderCsv<Row>(brand: Branding, spec: ReportSpec<Row>) {
    const escape = (value: string): string =>
      /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    const line = (cells: string[]) => cells.map(escape).join(',');

    const rows: string[] = [
      // Preamble: a spreadsheet shows these as two ordinary rows above the
      // table, which is the closest CSV gets to a letterhead.
      line([brand.schoolName]),
      line([spec.title + (spec.subtitle ? ` — ${spec.subtitle}` : '')]),
      line([`Generated ${this.timestamp()}`]),
      '',
      line(spec.columns.map((column) => column.header)),
      ...spec.rows.map((row) =>
        line(spec.columns.map((column) => column.value(row))),
      ),
    ];

    if (spec.summary?.length) {
      rows.push('');
      for (const entry of spec.summary) {
        rows.push(line([entry.label, entry.value]));
      }
    }

    rows.push('');
    rows.push(line(['Powered by GridLearnia']));

    // Leading BOM so Excel opens it as UTF-8 instead of mangling accents.
    return {
      buffer: Buffer.from(`﻿${rows.join('\r\n')}`, 'utf8'),
      fileName: `${spec.fileName}.csv`,
    };
  }

  // ------------------------------------------------------------------- PDF

  private async renderPdf<Row>(brand: Branding, spec: ReportSpec<Row>) {
    const doc = new PDFDocument({
      size: 'A4',
      // Wide tables read better landscape; narrow ones waste less paper upright.
      layout: spec.columns.length > 6 ? 'landscape' : 'portrait',
      margin: PAGE_MARGIN,
      bufferPages: true,
      info: { Title: spec.title, Author: brand.schoolName, Creator: 'GridLearnia' },
    });

    const chunks: Buffer[] = [];
    // pdfkit is a stream: doc.end() only *starts* the flush, so the bytes are
    // not complete until 'end' fires. Settle that promise before returning.
    const finished = new Promise<Buffer>((resolve, reject) => {
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });

    const left = PAGE_MARGIN;
    const right = doc.page.width - PAGE_MARGIN;
    const tableWidth = right - left;
    const totalWeight = spec.columns.reduce(
      (sum, column) => sum + (column.width ?? 1),
      0,
    );
    const widths = spec.columns.map(
      (column) => ((column.width ?? 1) / totalWeight) * tableWidth,
    );

    const bodyTop = PAGE_MARGIN + HEADER_HEIGHT;
    const bodyBottom = doc.page.height - PAGE_MARGIN - FOOTER_HEIGHT;

    this.drawHeader(doc, brand, spec, left, right);
    let y = bodyTop;
    y = this.drawTableHead(doc, spec, widths, left, right, y);

    spec.rows.forEach((row, index) => {
      if (y + ROW_HEIGHT > bodyBottom) {
        doc.addPage();
        this.drawHeader(doc, brand, spec, left, right);
        y = this.drawTableHead(doc, spec, widths, left, right, bodyTop);
      }

      // Zebra striping: a fee statement is read across a row, and the eye
      // needs the guide once a table runs past a dozen lines.
      if (index % 2 === 1) {
        doc.rect(left, y, tableWidth, ROW_HEIGHT).fill(COLORS.zebra);
      }

      doc.font('Helvetica').fontSize(8.5).fillColor(COLORS.charcoal);
      let x = left;
      spec.columns.forEach((column, columnIndex) => {
        doc.text(column.value(row), x + 4, y + 6, {
          width: widths[columnIndex] - 8,
          align: column.align ?? 'left',
          lineBreak: false,
          ellipsis: true,
        });
        x += widths[columnIndex];
      });
      y += ROW_HEIGHT;
    });

    if (spec.rows.length === 0) {
      doc
        .font('Helvetica-Oblique')
        .fontSize(9)
        .fillColor(COLORS.muted)
        .text('No records matched this report.', left, y + 8, {
          width: tableWidth,
          align: 'center',
        });
      y += ROW_HEIGHT;
    }

    if (spec.summary?.length) {
      if (y + ROW_HEIGHT * (spec.summary.length + 1) > bodyBottom) {
        doc.addPage();
        this.drawHeader(doc, brand, spec, left, right);
        y = bodyTop;
      }
      y += 8;
      doc
        .moveTo(left, y)
        .lineTo(right, y)
        .lineWidth(0.5)
        .strokeColor(COLORS.edge)
        .stroke();
      y += 8;
      for (const entry of spec.summary) {
        doc
          .font('Helvetica-Bold')
          .fontSize(9)
          .fillColor(COLORS.charcoal)
          .text(entry.label, left, y, { width: tableWidth / 2 })
          .text(entry.value, left + tableWidth / 2, y, {
            width: tableWidth / 2,
            align: 'right',
          });
        y += 16;
      }
    }

    // Footers last: bufferPages means the page count is only known now.
    this.drawFooters(doc, left, right);
    doc.end();

    return { buffer: await finished, fileName: `${spec.fileName}.pdf` };
  }

  private drawHeader<Row>(
    doc: PDFKit.PDFDocument,
    brand: Branding,
    spec: ReportSpec<Row>,
    left: number,
    right: number,
  ): void {
    const top = PAGE_MARGIN;
    let textLeft = left;

    if (brand.logo) {
      try {
        // fit alone keeps the aspect ratio and pins the image to (left, top),
        // which is exactly the top-left placement we want.
        doc.image(brand.logo, left, top, { fit: [LOGO_BOX, LOGO_BOX] });
        textLeft = left + LOGO_BOX + 12;
      } catch {
        // A corrupt or unsupported image must not take the whole export down —
        // fall back to the wordmark alone.
        textLeft = left;
      }
    }

    doc
      .font('Helvetica-Bold')
      .fontSize(14)
      .fillColor(COLORS.charcoal)
      .text(brand.schoolName, textLeft, top + 2, {
        width: right - textLeft - 150,
        lineBreak: false,
        ellipsis: true,
      });

    if (brand.strapline) {
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor(COLORS.muted)
        .text(brand.strapline, textLeft, top + 20, {
          width: right - textLeft - 150,
          lineBreak: false,
          ellipsis: true,
        });
    }

    doc
      .font('Helvetica-Bold')
      .fontSize(10)
      .fillColor(COLORS.charcoal)
      .text(spec.title, right - 200, top + 2, { width: 200, align: 'right' });

    const meta = [spec.subtitle, `Generated ${this.timestamp()}`]
      .filter(Boolean)
      .join(' · ');
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor(COLORS.muted)
      .text(meta, right - 240, top + 18, { width: 240, align: 'right' });

    const ruleY = top + HEADER_HEIGHT - 16;
    doc
      .moveTo(left, ruleY)
      .lineTo(right, ruleY)
      .lineWidth(2)
      .strokeColor(COLORS.accent)
      .stroke();
  }

  private drawTableHead<Row>(
    doc: PDFKit.PDFDocument,
    spec: ReportSpec<Row>,
    widths: number[],
    left: number,
    right: number,
    y: number,
  ): number {
    doc.rect(left, y, right - left, HEADER_ROW_HEIGHT).fill(COLORS.charcoal);
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#ffffff');

    let x = left;
    spec.columns.forEach((column, index) => {
      doc.text(column.header, x + 4, y + 8, {
        width: widths[index] - 8,
        align: column.align ?? 'left',
        lineBreak: false,
        ellipsis: true,
      });
      x += widths[index];
    });

    return y + HEADER_ROW_HEIGHT;
  }

  /** "Powered by GridLearnia" plus page numbers, on every page. */
  private drawFooters(
    doc: PDFKit.PDFDocument,
    left: number,
    right: number,
  ): void {
    const range = doc.bufferedPageRange();
    for (let index = 0; index < range.count; index += 1) {
      doc.switchToPage(range.start + index);
      const y = doc.page.height - PAGE_MARGIN - 14;

      doc
        .moveTo(left, y - 8)
        .lineTo(right, y - 8)
        .lineWidth(0.5)
        .strokeColor(COLORS.edge)
        .stroke();

      doc
        .font('Helvetica')
        .fontSize(7.5)
        .fillColor(COLORS.muted)
        .text('Powered by GridLearnia', left, y, {
          width: (right - left) / 2,
          lineBreak: false,
        })
        .text(`Page ${index + 1} of ${range.count}`, left + (right - left) / 2, y, {
          width: (right - left) / 2,
          align: 'right',
          lineBreak: false,
        });
    }
  }

  private timestamp(): string {
    return new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  }
}
