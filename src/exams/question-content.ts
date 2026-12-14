import { BadRequestException } from '@nestjs/common';
import { QuestionType } from '@prisma/client';

/**
 * What a question holds, by type. Stored as JSON on Question.content and
 * checked here on every write, so the paper renderer and the app can trust
 * the shape. `answer` is the marking scheme: the expected answer, or the
 * points a marker looks for.
 */
export interface McqOption {
  text: string;
  correct: boolean;
}

export interface SubPart {
  text: string;
  marks: number;
  answer: string;
  lines: number;
}

export interface Part extends SubPart {
  imageId?: string;
  /** (i), (ii)… When present, the part's marks are the sum of these. */
  parts?: SubPart[];
}

export interface MatchPair {
  left: string;
  right: string;
}

export type QuestionContent =
  | { stem: string; imageId?: string; options: McqOption[]; explanation?: string }
  | { stem: string; imageId?: string; answer: boolean; explanation?: string }
  | { stem: string; imageId?: string; answer: string; lines: number }
  | { stem: string; imageId?: string; answers: string[] }
  | { stem: string; imageId?: string; parts: Part[] }
  | { stem: string; imageId?: string; pairs: MatchPair[]; answerNote?: string };

export interface CheckedQuestion {
  content: QuestionContent;
  /** STRUCTURED questions are worth the sum of their parts. */
  marks: number;
  searchText: string;
}

const MAX_TEXT = 5000;
const MAX_LINES = 40;
/** Blanks in a fill-in question: three or more underscores. */
export const BLANK = /_{3,}/g;

type Raw = Record<string, unknown>;

function fail(message: string): never {
  throw new BadRequestException(message);
}

function text(value: unknown, label: string, required = true): string {
  if (value === undefined || value === null || value === '') {
    if (required) fail(`${label} is required`);
    return '';
  }
  if (typeof value !== 'string') fail(`${label} must be text`);
  const trimmed = value.trim();
  if (required && !trimmed) fail(`${label} is required`);
  if (trimmed.length > MAX_TEXT) fail(`${label} is too long (${MAX_TEXT} characters at most)`);
  return trimmed;
}

function lines(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > MAX_LINES) {
    fail(`Answer lines must be a whole number from 0 to ${MAX_LINES}`);
  }
  return n;
}

function marks(value: unknown, label: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 1000) fail(`${label} must be more than 0`);
  return Math.round(n * 2) / 2; // half marks at most
}

function imageId(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/i.test(value)) fail('Unknown diagram');
  return value;
}

function list(value: unknown, label: string, min: number, max: number): Raw[] {
  if (!Array.isArray(value)) fail(`${label} are required`);
  if (value.length < min) fail(`Add at least ${min} ${label.toLowerCase()}`);
  if (value.length > max) fail(`${max} ${label.toLowerCase()} at most`);
  return value.map((item) => (item && typeof item === 'object' ? (item as Raw) : {}));
}

function subPart(raw: Raw, label: string): SubPart {
  return {
    text: text(raw.text, `${label} text`),
    marks: marks(raw.marks, `${label} marks`),
    answer: text(raw.answer, `${label} answer`, false),
    lines: lines(raw.lines, 3),
  };
}

/**
 * Checks and tidies a question's content for its type. `givenMarks` is the
 * marks the teacher entered; STRUCTURED questions ignore it and add up their
 * parts instead.
 */
export function checkQuestion(
  type: QuestionType,
  raw: unknown,
  givenMarks: unknown,
): CheckedQuestion {
  const c: Raw = raw && typeof raw === 'object' ? (raw as Raw) : {};
  const stem = text(c.stem, 'The question', type !== 'STRUCTURED');
  const image = imageId(c.imageId);
  const base = { stem, ...(image ? { imageId: image } : {}) };
  const words: string[] = [stem];

  let content: QuestionContent;
  let total: number | null = null;

  switch (type) {
    case 'MULTIPLE_CHOICE': {
      const options = list(c.options, 'Choices', 2, 6).map((o, i) => ({
        text: text(o.text, `Choice ${String.fromCharCode(65 + i)}`),
        correct: o.correct === true,
      }));
      const correct = options.filter((o) => o.correct).length;
      if (correct !== 1) fail('Mark exactly one choice as correct');
      const explanation = text(c.explanation, 'Explanation', false);
      content = { ...base, options, ...(explanation ? { explanation } : {}) };
      words.push(...options.map((o) => o.text));
      break;
    }
    case 'TRUE_FALSE': {
      if (typeof c.answer !== 'boolean') fail('Choose whether the statement is true or false');
      const explanation = text(c.explanation, 'Explanation', false);
      content = { ...base, answer: c.answer, ...(explanation ? { explanation } : {}) };
      break;
    }
    case 'SHORT_ANSWER':
    case 'ESSAY': {
      const answer = text(c.answer, type === 'ESSAY' ? 'Marking points' : 'The answer', false);
      content = { ...base, answer, lines: lines(c.lines, type === 'ESSAY' ? 20 : 3) };
      words.push(answer);
      break;
    }
    case 'FILL_BLANK': {
      const blanks = stem.match(BLANK)?.length ?? 0;
      if (blanks === 0) fail('Mark each blank with three underscores: ___');
      const answers = list(c.answers, 'Answers', blanks, blanks).map((a, i) =>
        text(a.text, `Answer for blank ${i + 1}`),
      );
      content = { ...base, answers };
      words.push(...answers);
      break;
    }
    case 'STRUCTURED': {
      const parts = list(c.parts, 'Parts', 1, 12).map((p, i): Part => {
        const label = `Part (${String.fromCharCode(97 + i)})`;
        const partImage = imageId(p.imageId);
        if (Array.isArray(p.parts) && p.parts.length > 0) {
          const subs = list(p.parts, `${label} sub-parts`, 1, 10).map((s, j) =>
            subPart(s, `${label} (${roman(j + 1)})`),
          );
          return {
            text: text(p.text, `${label} text`, false),
            marks: subs.reduce((sum, s) => sum + s.marks, 0),
            answer: '',
            lines: 0,
            parts: subs,
            ...(partImage ? { imageId: partImage } : {}),
          };
        }
        return { ...subPart(p, label), ...(partImage ? { imageId: partImage } : {}) };
      });
      total = parts.reduce((sum, p) => sum + p.marks, 0);
      content = { ...base, parts };
      for (const p of parts) {
        words.push(p.text, p.answer, ...(p.parts ?? []).flatMap((s) => [s.text, s.answer]));
      }
      break;
    }
    case 'MATCHING': {
      const pairs = list(c.pairs, 'Pairs', 2, 10).map((p, i) => ({
        left: text(p.left, `Item ${i + 1}`),
        right: text(p.right, `Match for item ${i + 1}`),
      }));
      content = { ...base, pairs };
      words.push(...pairs.flatMap((p) => [p.left, p.right]));
      break;
    }
    default:
      fail('Unknown question type');
  }

  return {
    content,
    marks: total ?? marks(givenMarks, 'Marks'),
    searchText: words.filter(Boolean).join(' ').slice(0, 20000),
  };
}

/** Diagram ids a question uses, so they can be checked as the school's own. */
export function imageIdsOf(content: QuestionContent): string[] {
  const ids = [content.imageId];
  if ('parts' in content) ids.push(...content.parts.map((p) => p.imageId));
  return ids.filter((id): id is string => !!id);
}

export function roman(n: number): string {
  return (
    ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii'][n - 1] ?? String(n)
  );
}
