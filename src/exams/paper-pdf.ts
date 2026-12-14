import PDFDocument from 'pdfkit';
import { letter, PaperVersion, PlacedQuestion, PlacedSection } from './paper-layout';
import { BLANK, Part, roman, SubPart } from './question-content';

export type PaperPdfKind = 'paper' | 'scheme';

export interface PaperPdfInput {
  schoolName: string;
  logo: Buffer | null;
  title: string;
  subject: string;
  level?: string | null;
  paperCode?: string | null;
  durationMinutes?: number | null;
  /** Instructions to candidates, in order. */
  instructions: string[];
  sections: PlacedSection[];
  images: Map<string, Buffer>;
  kind: PaperPdfKind;
  version: PaperVersion;
  /** Print the version letter (when the paper is sat in more than one version). */
  showVersion: boolean;
}

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = { top: 48, bottom: 64, left: 56, right: 56 };
const CONTENT = PAGE.width - MARGIN.left - MARGIN.right;
const INDENT = 26; // question text, after the number
const SUB_INDENT = 24; // (a), then (i)
const MARKS_COL = 72; // marks, right-aligned in the margin column
const LINE_GAP = 22; // between answer lines
const INK = '#111827';
const SOFT = '#4b5563';
const SCHEME_INK = '#14532d';

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const marksLabel = (n: number) => `(${fmt(n)} mark${n === 1 ? '' : 's'})`;

/**
 * Renders a question paper or its marking scheme. Rendered twice: the first
 * pass counts the pages, so the cover can say "This paper consists of N
 * printed pages", as candidates are told to check.
 */
export async function renderPaperPdf(input: PaperPdfInput): Promise<Buffer> {
  const first = await draw(input, 0);
  return (await draw(input, first.pages)).buffer;
}

function draw(input: PaperPdfInput, pageCount: number): Promise<{ buffer: Buffer; pages: number }> {
  const doc = new PDFDocument({
    size: 'A4',
    margins: MARGIN,
    bufferPages: true,
    info: {
      Title: `${input.subject} ${input.title}${input.kind === 'scheme' ? ' marking scheme' : ''}`,
      Author: input.schoolName,
    },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) =>
    doc.on('end', () => resolve(Buffer.concat(chunks))),
  );

  const scheme = input.kind === 'scheme';
  const left = MARGIN.left;
  const bottom = PAGE.height - MARGIN.bottom;

  const ensure = (height: number) => {
    if (doc.y + height > bottom) doc.addPage();
  };
  const font = (
    name: 'Times-Roman' | 'Times-Bold' | 'Times-Italic' | 'Times-BoldItalic',
    size: number,
    color = INK,
  ) => doc.font(name).fontSize(size).fillColor(color);

  // ── Cover ───────────────────────────────────────────────────────────────
  if (input.logo) {
    try {
      doc.image(input.logo, PAGE.width / 2 - 28, doc.y, { fit: [56, 56], align: 'center' });
      doc.y += 62;
    } catch {
      // An unreadable logo never stops a paper from printing.
    }
  }
  const centred = (text: string, f: Parameters<typeof font>[0], size: number, gap = 2) => {
    font(f, size).text(text, left, doc.y, { width: CONTENT, align: 'center' });
    doc.y += gap;
  };
  centred(input.schoolName.toUpperCase(), 'Times-Bold', 15);
  centred(input.title.toUpperCase(), 'Times-Bold', 13);
  centred(
    [input.subject.toUpperCase(), input.paperCode].filter(Boolean).join('   '),
    'Times-Bold',
    12,
  );
  const meta = [
    input.level,
    input.durationMinutes ? `Time: ${duration(input.durationMinutes)}` : null,
  ]
    .filter(Boolean)
    .join('      ');
  if (meta) centred(meta, 'Times-Roman', 12);
  if (scheme) {
    doc.y += 4;
    centred('MARKING SCHEME', 'Times-Bold', 13);
  }
  if (input.showVersion) {
    const y = doc.y;
    font('Times-Bold', 11).text(`Version ${input.version}`, left, MARGIN.top, {
      width: CONTENT,
      align: 'right',
    });
    doc.y = y;
  }
  doc.y += 10;

  if (!scheme) {
    candidateBox();
    instructions();
    examinerGrid();
  } else {
    const total = input.sections.reduce((sum, s) => sum + s.marks, 0);
    font('Times-Italic', 11, SOFT).text(
      `Total: ${fmt(total)} marks. Award marks for each point shown; accept other correct answers.`,
      left,
      doc.y,
      { width: CONTENT, align: 'center' },
    );
    doc.y += 12;
  }

  // ── Sections and questions ─────────────────────────────────────────────
  for (const section of input.sections) {
    if (section.questions.length === 0) continue;
    ensure(80);
    doc.y += 6;
    font('Times-Bold', 12).text(
      `${section.title.toUpperCase()} (${fmt(section.marks)} marks)`,
      left,
      doc.y,
      {
        width: CONTENT,
        align: 'center',
      },
    );
    if (section.instructions) {
      doc.y += 2;
      font('Times-Italic', 11).text(section.instructions, left, doc.y, {
        width: CONTENT,
        align: 'center',
      });
    }
    doc.y += 10;
    for (const q of section.questions) question(q);
  }

  if (!scheme) {
    ensure(30);
    doc.y += 14;
    font('Times-BoldItalic', 11).text('END', left, doc.y, { width: CONTENT, align: 'center' });
  }

  footers();
  const pages = doc.bufferedPageRange().count;
  doc.end();
  return done.then((buffer) => ({ buffer, pages }));

  // ── Pieces ─────────────────────────────────────────────────────────────

  function candidateBox() {
    const top = doc.y;
    const pad = 10;
    const row = (fields: [string, number][], y: number) => {
      let x = left + pad;
      for (const [label, width] of fields) {
        font('Times-Roman', 11).text(label, x, y, { lineBreak: false });
        const start = x + doc.widthOfString(label) + 4;
        dotted(start, x + width - 8, y + 11);
        x += width;
      }
    };
    const inner = CONTENT - pad * 2;
    row(
      [
        ['Name:', inner * 0.62],
        ['Adm No:', inner * 0.38],
      ],
      top + pad,
    );
    row(
      [
        ['Class:', inner * 0.34],
        ['Signature:', inner * 0.36],
        ['Date:', inner * 0.3],
      ],
      top + pad + 26,
    );
    const height = pad * 2 + 40;
    doc.lineWidth(0.8).strokeColor(INK).rect(left, top, CONTENT, height).stroke();
    doc.y = top + height + 14;
  }

  function instructions() {
    const items = [...input.instructions];
    if (pageCount > 0) {
      items.push(
        `This paper consists of ${pageCount} printed page${pageCount === 1 ? '' : 's'}. Check that all the pages are printed as indicated and that no questions are missing.`,
      );
    } else {
      items.push(
        'This paper consists of 00 printed pages. Check that all the pages are printed as indicated and that no questions are missing.',
      );
    }
    font('Times-Bold', 11).text('Instructions to candidates', left, doc.y);
    doc.y += 3;
    items.forEach((text, i) => {
      const y = doc.y;
      font('Times-Roman', 11).text(`(${String.fromCharCode(97 + i)})`, left, y, {
        lineBreak: false,
      });
      font('Times-Roman', 11).text(text, left + 24, y, { width: CONTENT - 24 });
      doc.y += 2;
    });
    doc.y += 10;
  }

  function examinerGrid() {
    const questions = input.sections.flatMap((s) => s.questions);
    if (questions.length === 0) return;
    const perRow = 13;
    const labelWidth = 92;
    const cell = (CONTENT - labelWidth) / (perRow + 1);
    const rowH = 18;
    const groups: PlacedQuestion[][] = [];
    for (let i = 0; i < questions.length; i += perRow) groups.push(questions.slice(i, i + perRow));

    ensure(26 + groups.length * rowH * 3 + 10);
    font('Times-Bold', 11).text("For examiner's use only", left, doc.y);
    doc.y += 4;
    const total = questions.reduce((sum, q) => sum + q.marks, 0);
    groups.forEach((group, g) => {
      const top = doc.y;
      const last = g === groups.length - 1;
      const labels = ['Question', 'Maximum score', "Candidate's score"];
      labels.forEach((label, r) => {
        const y = top + r * rowH;
        doc.lineWidth(0.6).strokeColor(INK).rect(left, y, labelWidth, rowH).stroke();
        font(r === 0 ? 'Times-Bold' : 'Times-Roman', 9.5).text(label, left + 4, y + 5, {
          width: labelWidth - 8,
          lineBreak: false,
        });
        const cells = [
          ...group.map((q) => (r === 0 ? String(q.number) : r === 1 ? fmt(q.marks) : '')),
        ];
        if (last) cells.push(r === 0 ? 'Total' : r === 1 ? fmt(total) : '');
        cells.forEach((value, c) => {
          const x = left + labelWidth + c * cell;
          doc.rect(x, y, cell, rowH).stroke();
          font(r === 0 ? 'Times-Bold' : 'Times-Roman', 9.5).text(value, x, y + 5, {
            width: cell,
            align: 'center',
            lineBreak: false,
          });
        });
      });
      doc.y = top + rowH * 3 + 6;
    });
    doc.y += 8;
  }

  function question(q: PlacedQuestion) {
    const c = q.content;
    const x = left + INDENT;
    const width = CONTENT - INDENT - MARKS_COL;
    const stem = 'answers' in c && !scheme ? c.stem.replace(BLANK, '____________________') : c.stem;
    font('Times-Roman', 12);
    ensure(Math.min(doc.heightOfString(stem || ' ', { width }) + 30, 140));
    doc.y += 4;
    const top = doc.y;
    font('Times-Bold', 12).text(`${q.number}.`, left, top, { lineBreak: false });
    if (q.type !== 'STRUCTURED') {
      font('Times-Italic', 11).text(marksLabel(q.marks), left + CONTENT - MARKS_COL, top + 1, {
        width: MARKS_COL,
        align: 'right',
        lineBreak: false,
      });
    }
    if (stem) font('Times-Roman', 12).text(stem, x, top, { width });
    else doc.y = top + 14;
    image(c.imageId, x, CONTENT - INDENT);
    doc.y += 4;

    if ('options' in c) {
      const options = q.options ?? c.options;
      if (scheme) {
        const i = options.findIndex((o) => o.correct);
        answer(`${letter(i)}. ${options[i]?.text ?? ''}`, x);
        if (c.explanation) note(c.explanation, x);
      } else {
        options.forEach((o, i) => {
          font('Times-Roman', 12);
          ensure(doc.heightOfString(o.text, { width: width - 24 }) + 4);
          const y = doc.y;
          font('Times-Bold', 12).text(`${letter(i)}.`, x, y, { lineBreak: false });
          font('Times-Roman', 12).text(o.text, x + 24, y, { width: width - 24 });
          doc.y += 3;
        });
      }
    } else if (q.type === 'TRUE_FALSE' && 'answer' in c && typeof c.answer === 'boolean') {
      if (scheme) {
        answer(c.answer ? 'True' : 'False', x);
        if ('explanation' in c && c.explanation) note(c.explanation, x);
      } else {
        font('Times-Roman', 12).text('True  /  False', x, doc.y, { width });
      }
    } else if ('answers' in c) {
      if (scheme) answer(c.answers.map((a, i) => `(${i + 1}) ${a}`).join('    '), x);
    } else if ('parts' in c) {
      c.parts.forEach((part, i) => partBlock(part, `(${String.fromCharCode(97 + i)})`, x));
    } else if ('pairs' in c) {
      matching(q, x);
    } else if ('answer' in c && typeof c.answer === 'string') {
      if (scheme) answer(c.answer || '(Marker’s judgement)', x);
      else lines(c.lines, x);
    }
    doc.y += 8;
  }

  function partBlock(part: Part, label: string, x: number) {
    const textX = x + SUB_INDENT;
    const width = CONTENT - INDENT - SUB_INDENT - MARKS_COL;
    font('Times-Roman', 12);
    ensure(Math.min(doc.heightOfString(part.text || ' ', { width }) + 24, 120));
    const top = doc.y;
    font('Times-Roman', 12).text(label, x, top, { lineBreak: false });
    if (!part.parts) {
      font('Times-Italic', 11).text(marksLabel(part.marks), left + CONTENT - MARKS_COL, top + 1, {
        width: MARKS_COL,
        align: 'right',
        lineBreak: false,
      });
    }
    if (part.text) font('Times-Roman', 12).text(part.text, textX, top, { width });
    else doc.y = top + 14;
    image(part.imageId, textX, CONTENT - INDENT - SUB_INDENT);
    doc.y += 3;
    if (part.parts) {
      part.parts.forEach((sub, j) => subBlock(sub, `(${roman(j + 1)})`, textX));
    } else if (scheme) {
      answer(part.answer || '(Marker’s judgement)', textX);
    } else {
      lines(part.lines, textX);
    }
    doc.y += 4;
  }

  function subBlock(sub: SubPart, label: string, x: number) {
    const textX = x + SUB_INDENT;
    const width = CONTENT - (textX - left) - MARKS_COL;
    font('Times-Roman', 12);
    ensure(Math.min(doc.heightOfString(sub.text, { width }) + 24, 100));
    const top = doc.y;
    font('Times-Roman', 12).text(label, x, top, { lineBreak: false });
    font('Times-Italic', 11).text(marksLabel(sub.marks), left + CONTENT - MARKS_COL, top + 1, {
      width: MARKS_COL,
      align: 'right',
      lineBreak: false,
    });
    font('Times-Roman', 12).text(sub.text, textX, top, { width });
    doc.y += 3;
    if (scheme) answer(sub.answer || '(Marker’s judgement)', textX);
    else lines(sub.lines, textX);
  }

  function matching(q: PlacedQuestion, x: number) {
    const c = q.content;
    if (!('pairs' in c)) return;
    const right = q.rightColumn ?? c.pairs.map((p) => p.right);
    if (scheme) {
      const pairs = c.pairs.map((p, i) => `${i + 1} - ${letter(right.indexOf(p.right))}`);
      answer(pairs.join('    '), x);
      return;
    }
    const colWidth = (CONTENT - INDENT) / 2 - 10;
    font('Times-Bold', 11);
    ensure(20);
    const head = doc.y;
    doc.text('Column A', x, head, { width: colWidth, lineBreak: false });
    doc.text('Column B', x + colWidth + 20, head, { width: colWidth, lineBreak: false });
    doc.y = head + 16;
    c.pairs.forEach((pair, i) => {
      font('Times-Roman', 12);
      const h = Math.max(
        doc.heightOfString(`${i + 1}. ${pair.left}`, { width: colWidth }),
        doc.heightOfString(`${letter(i)}. ${right[i]}`, { width: colWidth }),
      );
      ensure(h + 4);
      const y = doc.y;
      doc.text(`${i + 1}. ${pair.left}`, x, y, { width: colWidth });
      doc.text(`${letter(i)}. ${right[i]}`, x + colWidth + 20, y, { width: colWidth });
      doc.y = y + h + 4;
    });
    doc.y += 4;
    font('Times-Roman', 12);
    ensure(LINE_GAP);
    const answerRow = c.pairs.map((_, i) => `${i + 1}. ______`).join('   ');
    doc.text(answerRow, x, doc.y, { width: CONTENT - INDENT });
  }

  function image(id: string | undefined, x: number, maxWidth: number) {
    const bytes = id ? input.images.get(id) : undefined;
    if (!bytes) return;
    try {
      const img = openImage(doc, bytes);
      const scale = Math.min(1, Math.min(maxWidth, 360) / img.width, 240 / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      ensure(h + 10);
      doc.y += 4;
      doc.image(bytes, x, doc.y, { width: w, height: h });
      doc.y += h + 4;
    } catch {
      // A diagram that won't decode is left out rather than stopping the paper.
    }
  }

  function lines(count: number, x: number) {
    for (let i = 0; i < count; i++) {
      ensure(LINE_GAP);
      const y = doc.y + LINE_GAP - 4;
      dotted(x, left + CONTENT, y);
      doc.y = y + 4;
    }
    if (count > 0) doc.y += 6;
  }

  function dotted(from: number, to: number, y: number) {
    doc
      .save()
      .lineWidth(0.6)
      .strokeColor('#6b7280')
      .dash(1, { space: 2.5 })
      .moveTo(from, y)
      .lineTo(to, y)
      .stroke()
      .undash()
      .restore();
  }

  function answer(text: string, x: number) {
    const width = CONTENT - (x - left) - MARKS_COL;
    font('Times-Roman', 11.5, SCHEME_INK);
    const h = doc.heightOfString(text, { width: width - 46 });
    ensure(h + 6);
    const y = doc.y;
    font('Times-Bold', 11.5, SCHEME_INK).text('Answer:', x, y, { lineBreak: false });
    font('Times-Roman', 11.5, SCHEME_INK).text(text, x + 46, y, { width: width - 46 });
    doc.y += 3;
    doc.fillColor(INK);
  }

  function note(text: string, x: number) {
    const width = CONTENT - (x - left) - MARKS_COL;
    font('Times-Italic', 11, SOFT);
    ensure(doc.heightOfString(text, { width }) + 4);
    doc.text(text, x, doc.y, { width });
    doc.fillColor(INK);
  }

  function footers() {
    const range = doc.bufferedPageRange();
    const code = [
      input.paperCode || input.subject,
      input.showVersion ? `Version ${input.version}` : null,
    ]
      .filter(Boolean)
      .join('   ');
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0;
      const y = PAGE.height - 40;
      font('Times-Roman', 9, SOFT).text(code, left, y, { width: CONTENT / 3, lineBreak: false });
      font('Times-Roman', 10, INK).text(`${i + 1}`, left + CONTENT / 3, y, {
        width: CONTENT / 3,
        align: 'center',
        lineBreak: false,
      });
      const last = i === range.start + range.count - 1;
      if (!last && !scheme) {
        font('Times-BoldItalic', 10, INK).text('Turn over', left + (CONTENT * 2) / 3, y, {
          width: CONTENT / 3,
          align: 'right',
          lineBreak: false,
        });
      }
      doc.page.margins.bottom = MARGIN.bottom;
    }
  }
}

/** pdfkit decodes images with openImage; its type declarations leave it out. */
export function openImage(
  doc: PDFKit.PDFDocument,
  bytes: Buffer,
): { width: number; height: number } {
  return (doc as unknown as { openImage(b: Buffer): { width: number; height: number } }).openImage(
    bytes,
  );
}

function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hours = h ? `${h} hour${h === 1 ? '' : 's'}` : '';
  const mins = m ? `${m} minutes` : '';
  return [hours, mins].filter(Boolean).join(' ');
}
