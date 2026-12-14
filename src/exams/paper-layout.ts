import { QuestionDifficulty, QuestionType } from '@prisma/client';
import { McqOption, QuestionContent } from './question-content';

/** Versions a paper can be printed in. A is the order the teacher set. */
export const VERSIONS = ['A', 'B', 'C', 'D'] as const;
export type PaperVersion = (typeof VERSIONS)[number];

/** A repeatable random sequence: the same seed always gives the same version. */
export function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: readonly T[], rand: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export interface Candidate {
  id: string;
  marks: number;
  difficulty: QuestionDifficulty;
}

/**
 * Picks questions worth `target` marks. With a difficulty mix, each level
 * first fills its share of the marks; whatever is left is then filled from
 * any level. Questions are tried in random order, so generating again gives
 * a different paper.
 */
export function pickQuestions(
  candidates: readonly Candidate[],
  target: number,
  mix: Partial<Record<QuestionDifficulty, number>> | undefined,
  rand: () => number,
): { ids: string[]; marks: number } {
  const pool = shuffle(candidates, rand);
  const taken = new Set<string>();
  let remaining = target;
  const fits = (q: Candidate, budget: number) =>
    q.marks <= budget + 1e-9 && q.marks <= remaining + 1e-9;
  const take = (q: Candidate) => {
    taken.add(q.id);
    remaining -= q.marks;
  };

  const weights = mix ? (Object.entries(mix) as [QuestionDifficulty, number][]) : [];
  const weightSum = weights.reduce((sum, [, w]) => sum + w, 0);
  if (weightSum > 0) {
    for (const [level, weight] of weights) {
      let budget = (target * weight) / weightSum;
      for (const q of pool) {
        if (q.difficulty !== level || taken.has(q.id) || !fits(q, budget)) continue;
        take(q);
        budget -= q.marks;
      }
    }
  }
  for (const q of pool) {
    if (!taken.has(q.id) && fits(q, remaining)) take(q);
  }
  return { ids: pool.filter((q) => taken.has(q.id)).map((q) => q.id), marks: target - remaining };
}

export interface LayoutSection {
  id: string;
  title: string;
  instructions?: string;
}

export interface LayoutItem {
  questionId: string;
  sectionId: string;
  marks: number;
  type: QuestionType;
  content: QuestionContent;
}

export interface PlacedQuestion extends LayoutItem {
  number: number;
  /** MCQ choices in printed order. */
  options?: McqOption[];
  /** Matching: the right-hand column in printed order. */
  rightColumn?: string[];
}

export interface PlacedSection extends LayoutSection {
  marks: number;
  questions: PlacedQuestion[];
}

/**
 * The paper as printed in one version: questions in order and numbered
 * straight through, choices and matching columns in printed order. Version A
 * keeps the teacher's order (only the matching column is mixed, or the
 * answers would line up); B, C and D shuffle questions within each section
 * and the choices within each question.
 */
export function layoutPaper(
  paperId: string,
  sections: readonly LayoutSection[],
  items: readonly LayoutItem[],
  version: PaperVersion,
): PlacedSection[] {
  const rand = seededRandom(`${paperId}:${version}`);
  let number = 0;
  return sections.map((section) => {
    let own = items.filter((i) => i.sectionId === section.id);
    if (version !== 'A') own = shuffle(own, rand);
    const questions = own.map((item): PlacedQuestion => {
      number += 1;
      const placed: PlacedQuestion = { ...item, number };
      const c = item.content;
      if ('options' in c) placed.options = version === 'A' ? c.options : shuffle(c.options, rand);
      if ('pairs' in c) {
        const columnRand = seededRandom(`${paperId}:${version}:${item.questionId}`);
        placed.rightColumn = shuffle(
          c.pairs.map((p) => p.right),
          columnRand,
        );
      }
      return placed;
    });
    return { ...section, marks: questions.reduce((sum, q) => sum + q.marks, 0), questions };
  });
}

export const letter = (i: number) => String.fromCharCode(65 + i);
