import { Prisma } from '@prisma/client';

/**
 * Money helpers. Every amount in the finance domain is a Decimal(14,2) in the
 * tenant's currency — never a JS number, which cannot represent 0.1 exactly and
 * drifts once you sum a few thousand invoice lines.
 */

export const ZERO = new Prisma.Decimal(0);

export const dec = (value: Prisma.Decimal.Value): Prisma.Decimal =>
  new Prisma.Decimal(value);

/** Round to cents the way an invoice does — half-up, matching how a bursar
 *  would round by hand. */
export const money = (value: Prisma.Decimal.Value): Prisma.Decimal =>
  new Prisma.Decimal(value).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

export const sum = (values: Prisma.Decimal.Value[]): Prisma.Decimal =>
  values.reduce<Prisma.Decimal>((acc, v) => acc.plus(v), ZERO);

/**
 * Parse a money value out of a spreadsheet cell. Source exports are messy:
 * "KES 12,500.00", "(500)" for negatives, "1 200", empty for zero. Returns
 * null when the cell cannot be read as money at all, so the caller can raise a
 * row error rather than silently importing a zero.
 */
export const parseMoney = (raw: unknown): Prisma.Decimal | null => {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Prisma.Decimal) return money(raw);
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? money(raw) : null;
  }

  let text = String(raw).trim();
  if (!text) return null;

  // Accounting negatives: (1,500.00) means -1500.00
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }

  // Strip currency symbols/codes and thousands separators (comma or space).
  text = text.replace(/[^\d.,\-\s]/g, '').replace(/[,\s]/g, '');
  if (text.startsWith('-')) {
    negative = true;
    text = text.slice(1);
  }
  if (!text || !/^\d*\.?\d*$/.test(text) || text === '.') return null;

  try {
    const value = money(text);
    return negative ? value.negated() : value;
  } catch {
    return null;
  }
};

export const isNegative = (value: Prisma.Decimal): boolean =>
  value.lessThan(ZERO);
