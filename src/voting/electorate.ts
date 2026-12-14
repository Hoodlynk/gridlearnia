import { BadRequestException } from '@nestjs/common';

/**
 * Who may vote, as rules rather than a list of names, so "every Grade 7
 * student" or "the board" means the same people however the school changes
 * before the vote is published. Publishing turns the rules into the voter list.
 */
export type VoterRule =
  /** Students with a login, in these grades or classes (all students if neither). */
  | { type: 'students'; gradeIds?: string[]; classIds?: string[] }
  /** Parents and guardians with a login, of students in these grades or classes. */
  | { type: 'guardians'; gradeIds?: string[]; classIds?: string[] }
  /** Staff who sign in, in these departments (all staff if none). */
  | { type: 'staff'; departmentIds?: string[] }
  /** The members of a voting group: a board, a committee. */
  | { type: 'group'; groupId: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ids(value: unknown, field: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (
    !Array.isArray(value) ||
    value.length > 200 ||
    value.some((v) => typeof v !== 'string' || !UUID.test(v))
  ) {
    throw new BadRequestException(`${field} must be a list of ids`);
  }
  return value.length ? [...new Set(value as string[])] : undefined;
}

/** Checks rules from a request or the database; throws a 400 naming what is wrong. */
export function parseElectorate(value: unknown, { allowEmpty = false } = {}): VoterRule[] {
  if (!Array.isArray(value)) throw new BadRequestException('Say who can vote');
  if (value.length === 0 && !allowEmpty) throw new BadRequestException('Say who can vote');
  if (value.length > 20) throw new BadRequestException('Too many voter rules (at most 20)');
  return value.map((raw, i): VoterRule => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const at = `electorate[${i}]`;
    switch (r.type) {
      case 'students':
      case 'guardians':
        return {
          type: r.type,
          gradeIds: ids(r.gradeIds, `${at}.gradeIds`),
          classIds: ids(r.classIds, `${at}.classIds`),
        };
      case 'staff':
        return { type: 'staff', departmentIds: ids(r.departmentIds, `${at}.departmentIds`) };
      case 'group': {
        if (typeof r.groupId !== 'string' || !UUID.test(r.groupId)) {
          throw new BadRequestException(`${at}.groupId must be an id`);
        }
        return { type: 'group', groupId: r.groupId };
      }
      default:
        throw new BadRequestException(`${at}.type must be students, guardians, staff or group`);
    }
  });
}

/** One person on a voter list. */
export interface Elector {
  userId: string;
  kind: 'student' | 'guardian' | 'staff' | 'member';
  /** "Grade 7 North", "Parents", "Staff", or a group's name: for turnout by group. */
  groupLabel: string;
}

/** People found by several rules are listed once, under the first rule that found them. */
export function mergeElectors(lists: Elector[][]): Elector[] {
  const seen = new Map<string, Elector>();
  for (const list of lists) for (const e of list) if (!seen.has(e.userId)) seen.set(e.userId, e);
  return [...seen.values()];
}
