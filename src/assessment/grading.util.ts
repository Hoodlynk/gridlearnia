import { Prisma } from '@prisma/client';

export interface BandResult {
  label: string;
  remark: string | null;
  points: number | null;
}

export type BandRow = {
  label: string;
  order: number;
  minScore: Prisma.Decimal | null;
  maxScore: Prisma.Decimal | null;
  points: Prisma.Decimal | null;
  remark: string | null;
};

/**
 * Map a percentage (0–100) to a grading band. A band matches when the
 * percentage falls within its [minScore, maxScore] window (either bound may be
 * open). Bands written in whole numbers leave gaps (A- ends at 79, A starts at
 * 80), so a percentage in a gap takes the highest band whose minimum it has
 * reached: 79.5 is an A-. Returns null when there's no scheme or nothing fits.
 */
export function bandForPercentage(
  bands: BandRow[],
  percentage: number,
): BandResult | null {
  const result = (b: BandRow): BandResult => ({
    label: b.label,
    remark: b.remark,
    points: b.points == null ? null : Number(b.points),
  });
  for (const b of bands) {
    const min = b.minScore == null ? -Infinity : Number(b.minScore);
    const max = b.maxScore == null ? Infinity : Number(b.maxScore);
    if (percentage >= min && percentage <= max) return result(b);
  }
  let best: BandRow | null = null;
  for (const b of bands) {
    const min = b.minScore == null ? -Infinity : Number(b.minScore);
    if (percentage >= min && (best === null || min > Number(best.minScore ?? -Infinity))) {
      best = b;
    }
  }
  return best ? result(best) : null;
}
