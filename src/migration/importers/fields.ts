import { Gender, Prisma } from '@prisma/client';
import { cell } from '../csv';
import { parseMoney } from '../../finance/money';
import { RowError } from './types';

/**
 * Field readers shared by every importer. Each pushes onto a per-row error list
 * rather than throwing, so one bad row reports every one of its problems in a
 * single pass and the school can fix the whole line at once.
 */
export class FieldReader {
  readonly errors: RowError[] = [];

  constructor(private readonly row: Record<string, string>) {}

  get ok(): boolean {
    return this.errors.length === 0;
  }

  fail(field: string, message: string): void {
    this.errors.push({ field, message });
  }

  optional(aliases: string[]): string | undefined {
    return cell(this.row, aliases);
  }

  required(field: string, aliases: string[]): string | undefined {
    const value = cell(this.row, aliases);
    if (!value) this.fail(field, `${field} is required`);
    return value;
  }

  /** Any of the accepted spellings for at least one of several columns. */
  eitherOf(
    field: string,
    groups: { name: string; aliases: string[] }[],
  ): Record<string, string | undefined> {
    const found: Record<string, string | undefined> = {};
    let any = false;
    for (const group of groups) {
      found[group.name] = cell(this.row, group.aliases);
      if (found[group.name]) any = true;
    }
    if (!any) {
      this.fail(
        field,
        `one of ${groups.map((g) => g.name).join(' or ')} is required`,
      );
    }
    return found;
  }

  money(
    field: string,
    aliases: string[],
    opts: { required?: boolean; allowNegative?: boolean } = {},
  ): Prisma.Decimal | undefined {
    const raw = cell(this.row, aliases);
    if (!raw) {
      if (opts.required) this.fail(field, `${field} is required`);
      return undefined;
    }
    const value = parseMoney(raw);
    if (value === null) {
      this.fail(field, `"${raw}" is not a valid amount`);
      return undefined;
    }
    if (!opts.allowNegative && value.isNegative()) {
      this.fail(field, `${field} cannot be negative`);
      return undefined;
    }
    return value;
  }

  number(
    field: string,
    aliases: string[],
    opts: { required?: boolean; min?: number; max?: number } = {},
  ): number | undefined {
    const raw = cell(this.row, aliases);
    if (!raw) {
      if (opts.required) this.fail(field, `${field} is required`);
      return undefined;
    }
    const value = Number(raw.replace(/[,\s]/g, ''));
    if (!Number.isFinite(value)) {
      this.fail(field, `"${raw}" is not a number`);
      return undefined;
    }
    if (opts.min !== undefined && value < opts.min) {
      this.fail(field, `${field} must be at least ${opts.min}`);
      return undefined;
    }
    if (opts.max !== undefined && value > opts.max) {
      this.fail(field, `${field} must be at most ${opts.max}`);
      return undefined;
    }
    return value;
  }

  /**
   * Read a date. Accepts ISO (2026-01-15) and the day-first formats schools
   * actually export (15/01/2026, 15-01-2026). Day-first is assumed for
   * ambiguous slashed dates because that is the tenant default locale; an ISO
   * string is always read as ISO.
   */
  date(
    field: string,
    aliases: string[],
    opts: { required?: boolean } = {},
  ): Date | undefined {
    const raw = cell(this.row, aliases);
    if (!raw) {
      if (opts.required) this.fail(field, `${field} is required`);
      return undefined;
    }

    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (iso) return this.buildDate(field, +iso[1], +iso[2], +iso[3], raw);

    const dayFirst = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/.exec(raw);
    if (dayFirst) {
      return this.buildDate(field, +dayFirst[3], +dayFirst[2], +dayFirst[1], raw);
    }

    this.fail(
      field,
      `"${raw}" is not a date — use YYYY-MM-DD or DD/MM/YYYY`,
    );
    return undefined;
  }

  private buildDate(
    field: string,
    year: number,
    month: number,
    day: number,
    raw: string,
  ): Date | undefined {
    const date = new Date(Date.UTC(year, month - 1, day));
    // Reject 31/02 rather than letting Date roll it into March.
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      this.fail(field, `"${raw}" is not a real calendar date`);
      return undefined;
    }
    return date;
  }

  /** Map a free-text cell onto an enum, accepting common source spellings. */
  enum<T extends string>(
    field: string,
    aliases: string[],
    lookup: Record<string, T>,
    opts: { required?: boolean; fallback?: T } = {},
  ): T | undefined {
    const raw = cell(this.row, aliases);
    if (!raw) {
      if (opts.required) this.fail(field, `${field} is required`);
      return opts.fallback;
    }
    const key = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
    const value = lookup[key];
    if (!value) {
      const allowed = [...new Set(Object.values(lookup))].join(', ');
      this.fail(field, `"${raw}" is not valid — expected one of: ${allowed}`);
      return undefined;
    }
    return value;
  }

  email(field: string, aliases: string[]): string | undefined {
    const raw = cell(this.row, aliases);
    if (!raw) return undefined;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) {
      this.fail(field, `"${raw}" is not a valid email address`);
      return undefined;
    }
    return raw.toLowerCase();
  }
}

export const GENDER_LOOKUP: Record<string, Gender> = {
  m: Gender.MALE,
  male: Gender.MALE,
  boy: Gender.MALE,
  f: Gender.FEMALE,
  female: Gender.FEMALE,
  girl: Gender.FEMALE,
  other: Gender.OTHER,
  o: Gender.OTHER,
};
