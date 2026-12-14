import PDFDocument from 'pdfkit';
import { Branding } from '../export/report.types';
import { CORE_COMPETENCIES, CORE_VALUES, ReportCard } from './report-cards';
import { formatAmount } from '../common/locale';

export interface ReportCardPdfInput {
  brand: Branding;
  /** The exam series: "End of Term 3 Examinations 2026". */
  title: string;
  /** "Term 3, 2026". */
  period: string | null;
  levelName: string;
  competency: boolean;
  hasPoints: boolean;
  comparedWith: string | null;
  /** Grade or level descriptions, printed as a key under CBC cards. */
  bands: { label: string; remark: string | null }[];
  closingDate: Date | null;
  nextTermOpens: Date | null;
  currency: string;
  principalName: string | null;
  /** Class teachers by class id. */
  classTeachers: Map<string, string>;
  note: string | null;
  cards: ReportCard[];
}

const PAGE = { width: 595.28, height: 841.89 };
const M = 36;
const W = PAGE.width - M * 2;
const BOTTOM = PAGE.height - M - 22;
const INK = '#111827';
const SOFT = '#4b5563';
const MUTED = '#6b7280';
const EDGE = '#d1d5db';
const FILL = '#f3f4f6';
const ACCENT = '#a3e635';

const fmt = (n: number | null | undefined, places = 1) =>
  n == null ? '—' : Number.isInteger(n) ? String(n) : n.toFixed(places);
const date = (d: Date | null) =>
  d
    ? d.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : null;
const signed = (n: number, places: number) =>
  `${n > 0 ? 'up' : 'down'} ${fmt(Math.abs(n), places)}`;

/** One page per student (more only if a card runs long), in the order given. */
export async function renderReportCards(input: ReportCardPdfInput): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: M,
    bufferPages: true,
    info: { Title: `${input.title}: report cards`, Author: input.brand.schoolName },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  input.cards.forEach((card, i) => {
    if (i > 0) doc.addPage();
    drawCard(doc, input, card);
  });
  if (input.cards.length === 0) {
    header(doc, input);
    doc.font('Helvetica').fontSize(11).fillColor(SOFT).text('No results to show.', M, 160);
  }

  // Footer on every page.
  const range = doc.bufferedPageRange();
  for (let p = range.start; p < range.start + range.count; p++) {
    doc.switchToPage(p);
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor(MUTED)
      .text(
        `${input.brand.schoolName}. Generated ${date(new Date())} with GridLearnia.`,
        M,
        PAGE.height - M - 8,
        { width: W, align: 'center', lineBreak: false },
      );
  }
  doc.end();
  return done;
}

type Doc = InstanceType<typeof PDFDocument>;

function header(doc: Doc, input: ReportCardPdfInput): number {
  let x = M;
  if (input.brand.logo) {
    try {
      doc.image(input.brand.logo, M, M, { fit: [52, 52] });
      x = M + 62;
    } catch {
      // A logo pdfkit can't read is left out rather than failing the card.
    }
  }
  doc
    .font('Helvetica-Bold')
    .fontSize(15)
    .fillColor(INK)
    .text(input.brand.schoolName, x, M + 4, { width: W - (x - M) - 170 });
  if (input.brand.strapline) {
    doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(input.brand.strapline, x, doc.y + 2);
  }
  doc
    .font('Helvetica-Bold')
    .fontSize(12)
    .fillColor(INK)
    .text('Report card', M + W - 170, M + 4, { width: 170, align: 'right' });
  doc
    .font('Helvetica')
    .fontSize(8.5)
    .fillColor(SOFT)
    .text(input.title, M + W - 170, doc.y + 2, { width: 170, align: 'right' });
  if (input.period) {
    doc.text(input.period, M + W - 170, doc.y + 1, { width: 170, align: 'right' });
  }
  const y = Math.max(M + 58, doc.y + 8);
  doc.rect(M, y, W, 2.5).fill(ACCENT);
  return y + 12;
}

function drawCard(doc: Doc, input: ReportCardPdfInput, card: ReportCard) {
  let y = header(doc, input);

  // ── Student ──
  const facts: [string, string][] = [
    ['Name', card.name],
    ['Admission number', card.admissionNumber],
    ['Class', `${input.levelName} ${card.className}`],
  ];
  const colW = W / facts.length;
  facts.forEach(([label, value], i) => {
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor(MUTED)
      .text(label, M + i * colW, y, { width: colW - 8 });
    doc
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .fillColor(INK)
      .text(value, M + i * colW, y + 10, { width: colW - 8, lineBreak: false, ellipsis: true });
  });
  y += 32;

  // ── Summary ──
  const tiles: [string, string, string?][] = input.competency
    ? []
    : [
        [
          'Mean grade',
          card.meanGrade ?? '—',
          input.hasPoints ? `${fmt(card.meanPoints, 3)} points` : `${fmt(card.mean)}%`,
        ],
        ['Total marks', fmt(card.total, 0), `${card.subjects.length} subjects, mean ${fmt(card.mean)}%`],
        [
          'Class position',
          card.classPosition ? `${card.classPosition} of ${card.classOutOf}` : '—',
          card.className,
        ],
        [
          'Overall position',
          card.position ? `${card.position} of ${card.outOf}` : '—',
          input.levelName,
        ],
      ];
  if (!input.competency && card.change != null && input.comparedWith) {
    tiles.push([
      'Change',
      card.change === 0 ? 'no change' : signed(card.change, input.hasPoints ? 3 : 1),
      `since ${input.comparedWith}`,
    ]);
  }
  if (tiles.length) {
    const tw = W / tiles.length;
    doc.rect(M, y, W, 44).fill(FILL);
    tiles.forEach(([label, value, sub], i) => {
      const tx = M + i * tw + 8;
      doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(label, tx, y + 6, { width: tw - 12 });
      doc
        .font('Helvetica-Bold')
        .fontSize(12)
        .fillColor(INK)
        .text(value, tx, y + 16, { width: tw - 12, lineBreak: false });
      if (sub) {
        doc
          .font('Helvetica')
          .fontSize(7)
          .fillColor(SOFT)
          .text(sub, tx, y + 31, { width: tw - 12, lineBreak: false, ellipsis: true });
      }
    });
    y += 54;
  }

  // ── Subjects ──
  type Col = { header: string; w: number; align?: 'left' | 'right' | 'center'; value: (s: ReportCard['subjects'][number]) => string };
  const cols: Col[] = input.competency
    ? [
        { header: 'Learning area', w: 2.1, value: (s) => s.name },
        { header: 'Level', w: 0.6, align: 'center', value: (s) => s.grade ?? '—' },
        { header: 'Performance', w: 1.5, value: (s) => s.descriptor ?? '' },
        { header: 'Remarks', w: 3, value: (s) => s.comment },
        { header: 'Teacher', w: 1.3, value: (s) => s.teacher ?? '' },
      ]
    : [
        { header: 'Subject', w: 2.1, value: (s) => s.name },
        { header: 'Marks %', w: 0.7, align: 'right', value: (s) => fmt(s.pct) },
        { header: 'Grade', w: 0.6, align: 'center', value: (s) => s.grade ?? '—' },
        ...(input.hasPoints
          ? [{ header: 'Points', w: 0.6, align: 'right' as const, value: (s: ReportCard['subjects'][number]) => fmt(s.points, 0) }]
          : []),
        {
          header: 'Position',
          w: 0.8,
          align: 'right',
          value: (s) => (s.position ? `${s.position}/${s.outOf}` : '—'),
        },
        { header: 'Remarks', w: 2.7, value: (s) => s.comment },
        { header: 'Teacher', w: 1.3, value: (s) => s.teacher ?? '' },
      ];
  const total = cols.reduce((n, c) => n + c.w, 0);
  const widths = cols.map((c) => (c.w / total) * W);
  const pad = 4;

  const headRow = () => {
    doc.rect(M, y, W, 16).fill(INK);
    let x = M;
    cols.forEach((c, i) => {
      doc
        .font('Helvetica-Bold')
        .fontSize(7.5)
        .fillColor('#ffffff')
        .text(c.header, x + pad, y + 4.5, { width: widths[i] - pad * 2, align: c.align ?? 'left' });
      x += widths[i];
    });
    y += 16;
  };
  headRow();
  doc.font('Helvetica').fontSize(8);
  card.subjects.forEach((s, r) => {
    const h =
      Math.max(
        ...cols.map((c, i) =>
          doc.heightOfString(c.value(s) || ' ', { width: widths[i] - pad * 2 }),
        ),
      ) + 7;
    if (y + h > BOTTOM) {
      doc.addPage();
      y = header(doc, input);
      headRow();
      doc.font('Helvetica').fontSize(8);
    }
    if (r % 2 === 1) doc.rect(M, y, W, h).fill(FILL);
    let x = M;
    cols.forEach((c, i) => {
      doc
        .font(i === 0 ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(8)
        .fillColor(c.header === 'Teacher' ? SOFT : INK)
        .text(c.value(s), x + pad, y + 3.5, { width: widths[i] - pad * 2, align: c.align ?? 'left' });
      x += widths[i];
    });
    y += h;
  });
  doc.moveTo(M, y).lineTo(M + W, y).lineWidth(0.5).strokeColor(EDGE).stroke();
  y += 8;

  const need = (h: number) => {
    if (y + h > BOTTOM) {
      doc.addPage();
      y = header(doc, input);
    }
  };

  // ── CBC: key, core competencies and values ──
  if (input.competency) {
    const key = input.bands
      .map((b) => (b.remark ? `${b.label}: ${b.remark}` : b.label))
      .join('    ');
    doc.font('Helvetica').fontSize(7.5).fillColor(SOFT).text(key, M, y, { width: W });
    y = doc.y + 8;
    const half = (W - 12) / 2;
    const ratingTable = (title: string, names: readonly string[], x: number, top: number) => {
      let ty = top;
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor(INK).text(title, x, ty);
      ty += 13;
      names.forEach((name, i) => {
        if (i % 2 === 0) doc.rect(x, ty, half, 13).fill(FILL);
        doc.font('Helvetica').fontSize(8).fillColor(INK).text(name, x + 4, ty + 3, { width: half - 40 });
        doc
          .font('Helvetica-Bold')
          .text(card.competencies[name] ?? '—', x + half - 34, ty + 3, { width: 30, align: 'center' });
        ty += 13;
      });
      return ty;
    };
    need(13 + 13 * Math.max(CORE_COMPETENCIES.length, CORE_VALUES.length) + 8);
    const a = ratingTable('Core competencies', CORE_COMPETENCIES, M, y);
    const b = ratingTable('Values', CORE_VALUES, M + half + 12, y);
    y = Math.max(a, b) + 10;
  }

  // ── Attendance, dates, fees ──
  const lines: string[] = [];
  if (card.attendance && card.attendance.days > 0) {
    const a = card.attendance;
    lines.push(
      `Attendance: present ${a.present + a.late} of ${a.days} days${a.absent ? `, absent ${a.absent}` : ''}${a.excused ? `, excused ${a.excused}` : ''}.`,
    );
  }
  const closing = date(input.closingDate);
  const opens = date(input.nextTermOpens);
  if (closing || opens) {
    lines.push(
      [closing && `This term closes on ${closing}.`, opens && `Next term opens on ${opens}.`]
        .filter(Boolean)
        .join(' '),
    );
  }
  if (card.feeBalance != null) {
    lines.push(
      card.feeBalance > 0
        ? `Fee balance: ${formatAmount(card.feeBalance, input.currency)}.`
        : 'Fees: fully paid.',
    );
  }
  if (lines.length) {
    need(14 * lines.length);
    doc.font('Helvetica').fontSize(8.5).fillColor(INK);
    for (const l of lines) {
      doc.text(l, M, y, { width: W });
      y = doc.y + 3;
    }
    y += 6;
  }

  // ── Remarks ──
  const remark = (label: string, text: string, by: string | null) => {
    const body = text.trim();
    const h = Math.max(doc.font('Helvetica').fontSize(8.5).heightOfString(body || ' ', { width: W - 16 }), 22);
    need(h + 40);
    doc.rect(M, y, W, h + 34).lineWidth(0.5).strokeColor(EDGE).stroke();
    doc.font('Helvetica-Bold').fontSize(8).fillColor(SOFT).text(label, M + 8, y + 6);
    doc.font('Helvetica').fontSize(8.5).fillColor(INK).text(body, M + 8, y + 17, { width: W - 16 });
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor(MUTED)
      .text(`${by ? `${by}. ` : ''}Signature: ____________________`, M + 8, y + h + 21, {
        width: W - 16,
        align: 'right',
      });
    y += h + 42;
  };
  remark("Class teacher's remarks", card.classTeacherComment, input.classTeachers.get(card.classId) ?? null);
  remark("Principal's remarks", card.principalComment, input.principalName);

  if (input.note) {
    need(20);
    doc.font('Helvetica-Oblique').fontSize(8).fillColor(SOFT).text(input.note, M, y, { width: W });
  }
}
