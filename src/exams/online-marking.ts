import { BadRequestException } from '@nestjs/common';
import { QuestionType } from '@prisma/client';
import { randomInt } from 'node:crypto';
import type { McqOption, MatchPair, Part, QuestionContent } from './question-content';

/**
 * Online tests: the order each student sees, what the student is shown of a
 * question (never the answer), the shape an answer may take, and automatic
 * marking of the question types that have one right answer.
 *
 * Answers by type:
 *   MULTIPLE_CHOICE  number    the option's index in the question as written
 *   TRUE_FALSE       boolean
 *   FILL_BLANK       string[]  one per blank
 *   MATCHING         (number | null)[]  for each item, the index of its match as written
 *   SHORT_ANSWER, ESSAY  string
 *   STRUCTURED       Record<string, string>  by part: "a", "b", "b.i", "b.ii"
 */

export interface LayoutEntry {
  questionId: string;
  /** Multiple choice: option indexes in the order this student sees them. */
  options?: number[];
  /** Matching: right-hand items in the order this student sees them. */
  rights?: number[];
}

export interface PaperQuestion {
  questionId: string;
  sectionId: string;
  type: QuestionType;
  marks: number;
  content: QuestionContent;
}

export type AnswerValue =
  number | boolean | string | (string | null)[] | (number | null)[] | Record<string, string>;
export type Answers = Record<string, AnswerValue>;

/** Types the computer marks; the rest wait for a teacher. */
export const AUTO_MARKED: ReadonlySet<QuestionType> = new Set<QuestionType>([
  'MULTIPLE_CHOICE',
  'TRUE_FALSE',
  'FILL_BLANK',
  'MATCHING',
]);

const MAX_ANSWER_TEXT = 10_000;

export function shuffled<T>(items: readonly T[], rand: (n: number) => number = randomInt): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/**
 * One student's paper. Sections stay in order; questions are shuffled within
 * their section, options within their question, when the test says so.
 */
export function buildLayout(
  questions: PaperQuestion[],
  opts: { shuffleQuestions: boolean; shuffleOptions: boolean },
  rand: (n: number) => number = randomInt,
): LayoutEntry[] {
  const sections: string[] = [];
  const bySection = new Map<string, PaperQuestion[]>();
  for (const q of questions) {
    if (!bySection.has(q.sectionId)) {
      sections.push(q.sectionId);
      bySection.set(q.sectionId, []);
    }
    bySection.get(q.sectionId)!.push(q);
  }
  return sections.flatMap((s) => {
    const list = bySection.get(s)!;
    return (opts.shuffleQuestions ? shuffled(list, rand) : list).map((q): LayoutEntry => {
      const entry: LayoutEntry = { questionId: q.questionId };
      if (q.type === 'MULTIPLE_CHOICE' && 'options' in q.content) {
        const order = range(q.content.options.length);
        entry.options = opts.shuffleOptions ? shuffled(order, rand) : order;
      }
      if (q.type === 'MATCHING' && 'pairs' in q.content) {
        // Matching always shuffles the right-hand side, or the answer is the order.
        entry.rights = shuffled(range(q.content.pairs.length), rand);
      }
      return entry;
    });
  });
}

/** What the student sees: the question without its answer or marking points. */
export function studentContent(q: PaperQuestion, entry: LayoutEntry) {
  const c = q.content as Record<string, unknown> & { stem: string; imageId?: string };
  const base = { stem: c.stem, ...(c.imageId ? { imageId: c.imageId } : {}) };
  switch (q.type) {
    case 'MULTIPLE_CHOICE': {
      const options = (c.options as McqOption[]) ?? [];
      const order = entry.options ?? range(options.length);
      return {
        ...base,
        options: order.map((index) => ({ index, text: options[index]?.text ?? '' })),
      };
    }
    case 'TRUE_FALSE':
      return base;
    case 'FILL_BLANK':
      return { ...base, blanks: ((c.answers as string[]) ?? []).length };
    case 'MATCHING': {
      const pairs = (c.pairs as MatchPair[]) ?? [];
      const order = entry.rights ?? range(pairs.length);
      return {
        ...base,
        lefts: pairs.map((p) => p.left),
        rights: order.map((index) => ({ index, text: pairs[index]?.right ?? '' })),
      };
    }
    case 'SHORT_ANSWER':
    case 'ESSAY':
      return { ...base, lines: (c.lines as number) ?? 3 };
    case 'STRUCTURED':
      return {
        ...base,
        parts: ((c.parts as Part[]) ?? []).map((p, i) => ({
          key: partKey(i),
          text: p.text,
          marks: p.marks,
          ...(p.imageId ? { imageId: p.imageId } : {}),
          ...(p.parts?.length
            ? {
                parts: p.parts.map((s, j) => ({
                  key: partKey(i, j),
                  text: s.text,
                  marks: s.marks,
                })),
              }
            : { lines: p.lines }),
        })),
      };
  }
}

const ROMAN = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'];
export function partKey(part: number, sub?: number): string {
  const letter = String.fromCharCode(97 + part);
  return sub === undefined ? letter : `${letter}.${ROMAN[sub] ?? sub + 1}`;
}

/** The keys a structured question's answer may use. */
function structuredKeys(content: QuestionContent): Set<string> {
  const parts = 'parts' in content ? content.parts : [];
  return new Set(
    parts.flatMap((p, i) =>
      p.parts?.length ? p.parts.map((_, j) => partKey(i, j)) : [partKey(i)],
    ),
  );
}

const bad = (message: string): never => {
  throw new BadRequestException(message);
};

const cleanText = (v: unknown, what: string): string => {
  if (typeof v !== 'string') bad(`${what} must be text`);
  const s = v as string;
  if (s.length > MAX_ANSWER_TEXT) bad(`${what} is too long`);
  return s;
};

/**
 * Checks one answer against its question and returns it in canonical form,
 * or null for "no answer". Anything else is refused.
 */
export function cleanAnswer(q: PaperQuestion, value: unknown): AnswerValue | null {
  if (value === null || value === undefined) return null;
  const c = q.content;
  switch (q.type) {
    case 'MULTIPLE_CHOICE': {
      const n = 'options' in c ? c.options.length : 0;
      if (!Number.isInteger(value) || (value as number) < 0 || (value as number) >= n) {
        bad('Choose one of the options');
      }
      return value as number;
    }
    case 'TRUE_FALSE':
      if (typeof value !== 'boolean') bad('Answer true or false');
      return value as boolean;
    case 'FILL_BLANK': {
      const n = 'answers' in c ? c.answers.length : 0;
      if (!Array.isArray(value) || value.length > n) bad('One answer per blank');
      const list = (value as unknown[]).map((v) =>
        v == null ? null : cleanText(v, 'A blank').slice(0, 500),
      );
      return list.every((v) => !v?.trim()) ? null : list;
    }
    case 'MATCHING': {
      const n = 'pairs' in c ? c.pairs.length : 0;
      if (!Array.isArray(value) || value.length > n) bad('One match per item');
      const list = (value as unknown[]).map((v) => {
        if (v == null) return null;
        if (!Number.isInteger(v) || (v as number) < 0 || (v as number) >= n)
          bad('Choose a match from the list');
        return v as number;
      });
      return list.every((v) => v === null) ? null : list;
    }
    case 'SHORT_ANSWER':
    case 'ESSAY': {
      const s = cleanText(value, 'The answer');
      return s.trim() ? s : null;
    }
    case 'STRUCTURED': {
      if (typeof value !== 'object' || Array.isArray(value)) bad('Answer each part');
      const keys = structuredKeys(c);
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (!keys.has(k)) bad('That part is not on this question');
        const s = cleanText(v, `Part (${k})`);
        if (s.trim()) out[k] = s;
      }
      return Object.keys(out).length ? out : null;
    }
  }
}

/** Lower case, trimmed, single spaces, no trailing full stop. */
export function normalise(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.。]+$/, '');
}

/** A blank's accepted answers: "Nairobi | NBI" or "Nairobi; NBI" accept either. */
export function accepted(answer: string): string[] {
  return answer
    .split(/\s*[|;]\s*/)
    .map(normalise)
    .filter(Boolean);
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Marks for an answer, or null when a teacher has to mark it. An unanswered
 * auto-marked question scores 0. Partial marks are shared equally between
 * blanks or pairs.
 */
export function autoMark(q: PaperQuestion, value: AnswerValue | null | undefined): number | null {
  if (!AUTO_MARKED.has(q.type)) return null;
  const c = q.content;
  if (value === null || value === undefined) return 0;
  switch (q.type) {
    case 'MULTIPLE_CHOICE':
      return 'options' in c && c.options[value as number]?.correct ? q.marks : 0;
    case 'TRUE_FALSE':
      return 'answer' in c && c.answer === value ? q.marks : 0;
    case 'FILL_BLANK': {
      const answers = 'answers' in c ? c.answers : [];
      if (answers.length === 0) return 0;
      const given = value as (string | null)[];
      const right = answers.filter((a, i) => {
        const g = given[i];
        return !!g && accepted(a).includes(normalise(g));
      }).length;
      return round2((q.marks * right) / answers.length);
    }
    case 'MATCHING': {
      const n = 'pairs' in c ? c.pairs.length : 0;
      if (n === 0) return 0;
      const given = value as (number | null)[];
      // Item i matches right-hand item i as written.
      const right = range(n).filter((i) => given[i] === i).length;
      return round2((q.marks * right) / n);
    }
    default:
      return null;
  }
}

/** The answer key a student sees once results are out (objective questions only). */
export function correctAnswer(q: PaperQuestion): AnswerValue | null {
  const c = q.content;
  switch (q.type) {
    case 'MULTIPLE_CHOICE':
      return 'options' in c ? c.options.findIndex((o) => o.correct) : null;
    case 'TRUE_FALSE':
      return 'answer' in c && typeof c.answer === 'boolean' ? c.answer : null;
    case 'FILL_BLANK':
      return 'answers' in c ? c.answers : null;
    case 'MATCHING':
      return 'pairs' in c ? range(c.pairs.length) : null;
    default:
      return null;
  }
}
