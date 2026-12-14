import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import {
  BUBBLE,
  labelX,
  MARKER,
  markerCentres,
  PAGE,
  QR,
  SheetLayout,
  sheetCode,
} from './answer-sheet';

export interface AnswerSheetStudent {
  enrollmentId: string;
  name: string;
  admissionNumber: string;
}

export interface AnswerSheetPdfInput {
  schoolName: string;
  assessmentId: string;
  title: string;
  subject: string;
  className: string;
  layout: SheetLayout;
  students: AnswerSheetStudent[];
}

const INK = '#111827';
const SOFT = '#4b5563';
const FAINT = '#b8bec8';

/** Every student's answer sheet, one after another, ready to print on A4. */
export function renderAnswerSheetsPdf(input: AnswerSheetPdfInput): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 0,
    autoFirstPage: false,
    info: { Title: `${input.title}: answer sheets`, Author: input.schoolName },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) =>
    doc.on('end', () => resolve(Buffer.concat(chunks))),
  );

  const pages = input.layout.pages;
  for (const student of input.students) {
    for (const page of pages) {
      doc.addPage({ size: 'A4', margin: 0 });
      drawFrame(doc, input, student, page.page, pages.length);
      if (page.teacherHeading) {
        const { x, y } = page.teacherHeading;
        const width = PAGE.width / 2 - MARKER.inset - 14;
        doc
          .moveTo(x, y + 4)
          .lineTo(x + width, y + 4)
          .lineWidth(0.5)
          .dash(2, { space: 2 })
          .strokeColor(SOFT)
          .stroke()
          .undash();
        doc
          .font('Helvetica-Bold')
          .fontSize(9)
          .fillColor(INK)
          .text('For the teacher', x, y + 10, { width, lineBreak: false });
        doc
          .font('Helvetica')
          .fontSize(7.5)
          .fillColor(SOFT)
          .text('Marks for written answers. Students leave these blank.', x + 72, y + 11, {
            width: width - 72,
            lineBreak: false,
          });
      }
      for (const row of page.rows) {
        if (row.label) {
          doc
            .font('Helvetica-Bold')
            .fontSize(row.kind.startsWith('score') ? 7.5 : 9)
            .fillColor(row.kind.startsWith('score') ? SOFT : INK)
            .text(row.label, labelX(row), row.bubbles[0].y - 4.5, {
              width: 40,
              lineBreak: false,
            });
        }
        for (const b of row.bubbles) {
          doc.circle(b.x, b.y, BUBBLE.radius).lineWidth(0.8).strokeColor(INK).stroke();
          doc
            .font('Helvetica')
            .fontSize(b.label.length > 1 ? 5.5 : 6.5)
            .fillColor(FAINT)
            .text(b.label, b.x - BUBBLE.radius, b.y - 3, {
              width: BUBBLE.radius * 2,
              align: 'center',
              lineBreak: false,
            });
        }
      }
    }
  }
  doc.end();
  return done;
}

function drawFrame(
  doc: PDFKit.PDFDocument,
  input: AnswerSheetPdfInput,
  student: AnswerSheetStudent,
  page: number,
  pageCount: number,
) {
  // Corner markers.
  for (const [cx, cy] of markerCentres()) {
    doc
      .rect(cx - MARKER.size / 2, cy - MARKER.size / 2, MARKER.size, MARKER.size)
      .fillColor('#000000')
      .fill();
  }

  // QR code.
  const qr = QRCode.create(
    sheetCode(input.assessmentId, student.enrollmentId, input.layout.version, page),
    { errorCorrectionLevel: 'M' },
  );
  const n = qr.modules.size;
  const quiet = 2;
  const cell = QR.size / (n + quiet * 2);
  doc.rect(QR.x, QR.y, QR.size, QR.size).fillColor('#ffffff').fill();
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.modules.get(r, c)) {
        doc
          .rect(QR.x + (c + quiet) * cell, QR.y + (r + quiet) * cell, cell + 0.05, cell + 0.05)
          .fillColor('#000000')
          .fill();
      }
    }
  }

  // Who and what.
  const left = MARKER.inset + MARKER.size + 12;
  const width = QR.x - left - 12;
  doc
    .font('Helvetica')
    .fontSize(8.5)
    .fillColor(SOFT)
    .text(input.schoolName, left, 30, { width, lineBreak: false, ellipsis: true });
  doc
    .font('Helvetica-Bold')
    .fontSize(13)
    .fillColor(INK)
    .text(`${input.subject}: ${input.title}`, left, 43, {
      width,
      lineBreak: false,
      ellipsis: true,
    });
  doc
    .font('Helvetica-Bold')
    .fontSize(11)
    .text(student.name, left, 66, { width, lineBreak: false, ellipsis: true });
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor(SOFT)
    .text(
      `${student.admissionNumber}   ${input.className}   Version ${input.layout.version}   Page ${page} of ${pageCount}`,
      left,
      82,
      { width, lineBreak: false, ellipsis: true },
    );
  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor(SOFT)
    .text(
      'Fill one circle completely with a dark pencil or pen. To change an answer, rub it out fully. Do not fold this sheet, or write near the black squares or the code.',
      left,
      102,
      { width, lineGap: 1, height: 34, ellipsis: true },
    );
  doc
    .moveTo(MARKER.inset + 4, 140)
    .lineTo(PAGE.width - MARKER.inset - 4, 140)
    .lineWidth(0.5)
    .strokeColor('#d1d5db')
    .stroke();
}
