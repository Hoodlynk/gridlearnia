import { AnswerValue, autoMark, PaperQuestion } from './online-marking';
import { letter, PaperVersion, PlacedSection } from './paper-layout';

/**
 * Answer sheets for printed papers: one per student, read back from a photo
 * or scan. Everything here is in PDF points on an A4 page, measured from the
 * top left. The same layout draws the PDF, tells the reader where each
 * bubble is, and turns the filled bubbles into marks, so the three can never
 * disagree.
 */

export const PAGE = { width: 595.28, height: 841.89 };
/** The four solid squares in the corners that the reader locks on to. */
export const MARKER = { size: 22, inset: 26 };
/** The QR code: which test, which student, which version and page. */
export const QR = { size: 78, x: PAGE.width - MARKER.inset - MARKER.size - 10 - 78, y: 30 };

const BODY_TOP = 150;
const BODY_BOTTOM = PAGE.height - MARKER.inset - MARKER.size - 16;
const COLUMN_LEFT = [MARKER.inset + 4, PAGE.width / 2 + 6];
const ROW_HEIGHT = 21;
const LABEL_WIDTH = 46;
export const BUBBLE = { radius: 6.2, gap: 19 };
const MAX_SCORE_BUBBLES = 10;
const TEACHER_HEADING = 30;

/** Centres of the corner markers: top left, top right, bottom right, bottom left. */
export function markerCentres(): [number, number][] {
  const near = MARKER.inset + MARKER.size / 2;
  const farX = PAGE.width - near;
  const farY = PAGE.height - near;
  return [
    [near, near],
    [farX, near],
    [farX, farY],
    [near, farY],
  ];
}

export type RowKind =
  'choice' | 'truefalse' | 'match' | 'score-units' | 'score-tens' | 'score-half';

export interface SheetBubble {
  x: number;
  y: number;
  /** Printed inside the bubble. */
  label: string;
}

export interface SheetRow {
  /** Unique on the sheet: what the reader reports filled bubbles against. */
  id: string;
  questionId: string;
  number: number;
  kind: RowKind;
  /** Printed to the left: "12", "12.3" (a matching item), "12 mark". */
  label: string;
  /** Exactly one bubble is expected (choices, a matching item, a mark). */
  single: boolean;
  bubbles: SheetBubble[];
}

export interface SheetPage {
  page: number;
  rows: SheetRow[];
  /** Where the "For the teacher" heading goes, on the page where those rows start. */
  teacherHeading?: { x: number; y: number };
}

export interface SheetLayout {
  version: PaperVersion;
  pages: SheetPage[];
}

/** What a bubble stands for, kept on the server only (it would give answers away). */
interface RowMeaning {
  row: SheetRow;
  /** choice: original option index; match: original right-hand index; score: marks. */
  values: (number | boolean)[];
  /** match rows: which left-hand item. */
  item?: number;
}

const OBJECTIVE = new Set(['MULTIPLE_CHOICE', 'TRUE_FALSE', 'MATCHING']);

/**
 * Lays the sheet out: rows flow down the left column, then the right, then
 * on to the next page. Returns the public layout and, alongside, what each
 * bubble means.
 */
export function buildSheet(
  sections: PlacedSection[],
  version: PaperVersion,
): { layout: SheetLayout; meanings: Map<string, RowMeaning> } {
  type Pending = {
    row: Omit<SheetRow, 'bubbles'>;
    labels: string[];
    values: (number | boolean)[];
    item?: number;
  };
  const pending: Pending[] = [];

  for (const section of sections) {
    for (const q of section.questions) {
      const c = q.content as unknown as Record<string, unknown>;
      const base = { questionId: q.questionId, number: q.number, single: true };
      if (q.type === 'MULTIPLE_CHOICE' && q.options) {
        const original = (c.options as unknown[]) ?? [];
        pending.push({
          row: { ...base, id: q.questionId, kind: 'choice', label: String(q.number) },
          labels: q.options.map((_, i) => letter(i)),
          values: q.options.map((o) => original.indexOf(o)),
        });
      } else if (q.type === 'TRUE_FALSE') {
        pending.push({
          row: { ...base, id: q.questionId, kind: 'truefalse', label: String(q.number) },
          labels: ['T', 'F'],
          values: [true, false],
        });
      } else if (q.type === 'MATCHING' && q.rightColumn) {
        const pairs = (c.pairs as { right: string }[]) ?? [];
        const used = new Set<number>();
        // Printed letter → index of that right-hand item in the question.
        const values = q.rightColumn.map((text) => {
          const i = pairs.findIndex((p, k) => p.right === text && !used.has(k));
          used.add(i);
          return i;
        });
        pairs.forEach((_, item) =>
          pending.push({
            row: {
              ...base,
              id: `${q.questionId}:${item}`,
              kind: 'match',
              label: `${q.number}.${item + 1}`,
            },
            labels: q.rightColumn!.map((_, i) => letter(i)),
            values,
            item,
          }),
        );
      } else {
        // Written answers: the teacher marks the script and fills in the mark.
        const whole = Math.floor(q.marks + 1e-9);
        if (whole > MAX_SCORE_BUBBLES) {
          const tens = Math.floor(whole / 10);
          pending.push({
            row: {
              ...base,
              id: `${q.questionId}:tens`,
              kind: 'score-tens',
              label: `${q.number} tens`,
            },
            labels: Array.from({ length: tens + 1 }, (_, i) => String(i * 10)),
            values: Array.from({ length: tens + 1 }, (_, i) => i * 10),
          });
          pending.push({
            row: {
              ...base,
              id: `${q.questionId}:units`,
              kind: 'score-units',
              label: `${q.number} units`,
            },
            labels: Array.from({ length: 10 }, (_, i) => String(i)),
            values: Array.from({ length: 10 }, (_, i) => i),
          });
        } else {
          pending.push({
            row: {
              ...base,
              id: `${q.questionId}:units`,
              kind: 'score-units',
              label: `${q.number} mark`,
            },
            labels: Array.from({ length: whole + 1 }, (_, i) => String(i)),
            values: Array.from({ length: whole + 1 }, (_, i) => i),
          });
        }
        if (q.marks >= 1) {
          pending.push({
            row: {
              ...base,
              id: `${q.questionId}:half`,
              kind: 'score-half',
              label: '',
              single: false,
            },
            labels: ['½'],
            values: [0.5],
          });
        }
      }
    }
  }

  const pages: SheetPage[] = [];
  const meanings = new Map<string, RowMeaning>();
  let page: SheetPage | null = null;
  let column = 0;
  let y = BODY_TOP;
  const newPage = () => {
    page = { page: pages.length + 1, rows: [] };
    pages.push(page);
    column = 0;
    y = BODY_TOP;
  };
  newPage();

  const room = (height: number) => {
    if (y + height <= BODY_BOTTOM) return;
    if (column === 0) {
      column = 1;
      y = BODY_TOP;
    } else newPage();
  };

  // The student's answers first, then the teacher's marks in a block of their own.
  const isScore = (p: Pending) => p.row.kind.startsWith('score');
  const ordered = [...pending.filter((p) => !isScore(p)), ...pending.filter(isScore)];
  let headed = false;

  for (let i = 0; i < ordered.length; i++) {
    const p = ordered[i];
    // The half-mark bubble shares the line of the mark row before it.
    const sameLine = p.row.kind === 'score-half';
    if (isScore(p) && !headed) {
      headed = true;
      if (i > 0) y += ROW_HEIGHT / 2;
      room(TEACHER_HEADING + ROW_HEIGHT);
      page!.teacherHeading = { x: COLUMN_LEFT[column], y };
      y += TEACHER_HEADING;
    }
    if (!sameLine) room(ROW_HEIGHT);
    const lineY = sameLine ? y - ROW_HEIGHT : y;
    const startX = sameLine
      ? lastRowEnd(page!) + BUBBLE.gap * 0.9
      : COLUMN_LEFT[column] + LABEL_WIDTH;
    const row: SheetRow = {
      ...p.row,
      bubbles: p.labels.map((label, k) => ({
        x: round(startX + k * BUBBLE.gap),
        y: round(lineY + ROW_HEIGHT / 2),
        label,
      })),
    };
    page!.rows.push(row);
    meanings.set(row.id, { row, values: p.values, item: p.item });
    if (!sameLine) y += ROW_HEIGHT;
  }

  return { layout: { version, pages }, meanings };
}

function lastRowEnd(page: SheetPage): number {
  const last = page.rows[page.rows.length - 1];
  return last.bubbles[last.bubbles.length - 1].x;
}

const round = (n: number) => Math.round(n * 100) / 100;

/** Where the row labels start, for the PDF. */
export function labelX(row: SheetRow): number {
  return row.bubbles[0].x - LABEL_WIDTH + BUBBLE.radius;
}

// ── The QR code ─────────────────────────────────────────────────────────────

const uuidToB64 = (id: string) => Buffer.from(id.replace(/-/g, ''), 'hex').toString('base64url');
const b64ToUuid = (s: string) => {
  const hex = Buffer.from(s, 'base64url').toString('hex');
  return hex.length === 32
    ? `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    : null;
};

/** "GL1.<assessment>.<enrollment>.<version>.<page>": short enough for a small, robust code. */
export function sheetCode(
  assessmentId: string,
  enrollmentId: string,
  version: PaperVersion,
  page: number,
) {
  return `GL1.${uuidToB64(assessmentId)}.${uuidToB64(enrollmentId)}.${version}.${page}`;
}

export function parseSheetCode(code: string) {
  const m = /^GL1\.([\w-]{22})\.([\w-]{22})\.([ABCD])\.(\d{1,2})$/.exec(code.trim());
  if (!m) return null;
  const assessmentId = b64ToUuid(m[1]);
  const enrollmentId = b64ToUuid(m[2]);
  if (!assessmentId || !enrollmentId) return null;
  return { assessmentId, enrollmentId, version: m[3] as PaperVersion, page: Number(m[4]) };
}

// ── Reading back ───────────────────────────────────────────────────────────

/**
 * Marks for one student from the bubbles read off their sheet. `filled` has
 * an entry, empty when blank, for every row on the pages that were read.
 * Objective questions are marked against the answer key (a blank or a double
 * answer scores 0); a written question gets the mark the teacher filled in,
 * or is left out if they filled in none. Questions on pages that were not
 * read are left out, so they keep whatever marks they had.
 */
export function marksFromSheet(
  questions: PaperQuestion[],
  meanings: Map<string, RowMeaning>,
  filled: Record<string, number[]>,
): { questionId: string; score: number }[] {
  const pickOne = (id: string): number | boolean | null => {
    const m = meanings.get(id);
    const picks = filled[id] ?? [];
    if (!m || picks.length !== 1) return null;
    const v = m.values[picks[0]];
    return v === undefined ? null : v;
  };

  const out: { questionId: string; score: number }[] = [];
  for (const q of questions) {
    if (OBJECTIVE.has(q.type)) {
      let answer: AnswerValue | null = null;
      if (q.type === 'MATCHING') {
        const items = [...meanings.values()].filter(
          (m) => m.row.questionId === q.questionId && m.row.kind === 'match' && m.row.id in filled,
        );
        if (items.length === 0) continue; // its page was not read
        const list: (number | null)[] = [];
        for (const m of items) {
          const v = pickOne(m.row.id);
          list[m.item!] = typeof v === 'number' ? v : null;
        }
        answer = list;
      } else {
        if (!meanings.has(q.questionId) || !(q.questionId in filled)) continue;
        const v = pickOne(q.questionId);
        answer = v === null ? null : v;
      }
      out.push({ questionId: q.questionId, score: autoMark(q, answer) ?? 0 });
      continue;
    }
    const unitsRow = `${q.questionId}:units`;
    if (!meanings.has(unitsRow)) continue;
    const units = pickOne(unitsRow);
    const tens = meanings.has(`${q.questionId}:tens`) ? pickOne(`${q.questionId}:tens`) : 0;
    if (typeof units !== 'number' || typeof tens !== 'number') continue; // not marked yet
    const half = (filled[`${q.questionId}:half`] ?? []).length > 0 ? 0.5 : 0;
    out.push({ questionId: q.questionId, score: Math.min(q.marks, tens + units + half) });
  }
  return out;
}
