import { BadRequestException } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { parseElectorate, VoterRule } from './electorate';
import { Method, PassRule } from './tally';

export type Kind = 'ELECTION' | 'POLL' | 'MOTION';
export type Release = 'IMMEDIATE' | 'AFTER_CLOSE' | 'MANUAL';
export type VoteStatus = 'draft' | 'upcoming' | 'open' | 'closed';

export interface QuestionInput {
  title: string;
  description?: string | null;
  method?: Method;
  maxChoices?: number;
  passRule?: PassRule;
  electorate?: unknown;
  choices?: { label: string; description?: string | null }[];
}

export interface QuestionPlan {
  position: number;
  title: string;
  description: string | null;
  method: Method;
  maxChoices: number;
  passRule: PassRule;
  electorate: VoterRule[] | null;
  choices: { position: number; label: string; description: string | null; code: string | null }[];
}

/** A motion's choices, always the same three. */
export const MOTION_CHOICES = [
  { label: 'For', code: 'YES' },
  { label: 'Against', code: 'NO' },
  { label: 'Abstain', code: 'ABSTAIN' },
];

const clean = (s: string | null | undefined) => (s ?? '').trim();

/**
 * Checks the questions against the kind of vote and fills in what follows from
 * it: a motion's questions are For / Against / Abstain; an election's are
 * offices with candidates; a poll may be either.
 */
export function planQuestions(kind: Kind, questions: QuestionInput[]): QuestionPlan[] {
  if (questions.length === 0) throw new BadRequestException('Add at least one question');
  return questions.map((q, i) => {
    const at = `Question ${i + 1}`;
    const title = clean(q.title);
    if (!title) throw new BadRequestException(`${at} needs a title`);
    const method: Method = kind === 'MOTION' ? 'YES_NO' : (q.method ?? 'SINGLE');
    if (kind === 'ELECTION' && method === 'YES_NO') {
      throw new BadRequestException(`${at}: an election question lists candidates`);
    }
    const electorate =
      q.electorate === undefined || q.electorate === null
        ? null
        : parseElectorate(q.electorate, { allowEmpty: true });

    if (method === 'YES_NO') {
      return {
        position: i,
        title,
        description: clean(q.description) || null,
        method,
        maxChoices: 1,
        passRule: q.passRule ?? 'SIMPLE_MAJORITY',
        electorate: electorate?.length ? electorate : null,
        choices: MOTION_CHOICES.map((c, j) => ({ position: j, description: null, ...c })),
      };
    }

    const choices = (q.choices ?? []).map((c) => ({
      label: clean(c.label),
      description: clean(c.description) || null,
    }));
    if (choices.some((c) => !c.label))
      throw new BadRequestException(`${at}: every choice needs a name`);
    const labels = new Set(choices.map((c) => c.label.toLowerCase()));
    if (labels.size !== choices.length) {
      throw new BadRequestException(`${at}: two choices have the same name`);
    }
    if (choices.length < 2) {
      throw new BadRequestException(
        kind === 'ELECTION'
          ? `${at} needs at least two candidates`
          : `${at} needs at least two choices`,
      );
    }
    const maxChoices = method === 'SINGLE' ? 1 : (q.maxChoices ?? 2);
    if (method === 'MULTIPLE' && (maxChoices < 2 || maxChoices > choices.length)) {
      throw new BadRequestException(
        `${at}: voters may pick between 2 and ${choices.length} choices`,
      );
    }
    return {
      position: i,
      title,
      description: clean(q.description) || null,
      method,
      maxChoices,
      passRule: 'SIMPLE_MAJORITY',
      electorate: electorate?.length ? electorate : null,
      choices: choices.map((c, j) => ({ position: j, code: null, ...c })),
    };
  });
}

export function statusOf(
  v: { publishedAt: Date | null; opensAt: Date; closesAt: Date; closedAt: Date | null },
  now: Date,
): VoteStatus {
  if (!v.publishedAt) return 'draft';
  if (v.closedAt || now >= v.closesAt) return 'closed';
  if (now < v.opensAt) return 'upcoming';
  return 'open';
}

/** When voting ended or will end. */
export const endOf = (v: { closesAt: Date; closedAt: Date | null }) => v.closedAt ?? v.closesAt;

/** Whether someone on the voter list may see the count yet. */
export function voterSeesResults(
  v: { release: Release; resultsPublishedAt: Date | null },
  status: VoteStatus,
  hasVoted: boolean,
): boolean {
  if (v.release === 'MANUAL') return v.resultsPublishedAt !== null;
  if (status === 'closed') return true;
  return v.release === 'IMMEDIATE' && hasVoted;
}

/**
 * Whether the organisers see the count. While voting is open they see only
 * turnout, so an early lead can't be passed around; unless results are live.
 */
export function organiserSeesResults(v: { release: Release }, status: VoteStatus): boolean {
  return status === 'closed' || (status === 'open' && v.release === 'IMMEDIATE');
}

export interface BallotQuestion {
  id: string;
  method: Method;
  maxChoices: number;
  choices: { id: string }[];
}

/**
 * Checks one voter's answers and returns a choice list for every question they
 * may answer: questions they skip are recorded as blank.
 */
export function checkAnswers(
  questions: BallotQuestion[],
  eligibleIds: string[],
  answers: { questionId: string; choiceIds: string[] }[],
): { questionId: string; choiceIds: string[] }[] {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const given = new Map<string, string[]>();
  for (const a of answers) {
    const q = byId.get(a.questionId);
    if (!q || !eligibleIds.includes(a.questionId)) {
      throw new BadRequestException('That question is not on your ballot');
    }
    if (given.has(a.questionId)) throw new BadRequestException('A question was answered twice');
    const picked = [...new Set(a.choiceIds)];
    const valid = new Set(q.choices.map((c) => c.id));
    if (picked.some((id) => !valid.has(id))) {
      throw new BadRequestException('A choice is not on your ballot');
    }
    if (picked.length > q.maxChoices) {
      throw new BadRequestException(
        q.maxChoices === 1 ? 'Pick one choice' : `Pick at most ${q.maxChoices} choices`,
      );
    }
    given.set(a.questionId, picked);
  }
  return questions
    .filter((q) => eligibleIds.includes(q.id))
    .map((q) => ({ questionId: q.id, choiceIds: given.get(q.id) ?? [] }));
}

/** No 0/O, 1/I/L: a receipt is read aloud and typed back. */
const RECEIPT_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** "K7QX-M3PA": shown once to the voter, stored only on their ballots. */
export function makeReceipt(rand: (n: number) => number = randomInt): string {
  let s = '';
  for (let i = 0; i < 8; i++) s += RECEIPT_ALPHABET[rand(RECEIPT_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Receipts as typed: any case, spaces or a missing dash. */
export function normaliseReceipt(input: string): string | null {
  const s = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.length !== 8 || [...s].some((c) => !RECEIPT_ALPHABET.includes(c))) return null;
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
