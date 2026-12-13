import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** The letters a school may choose: 1 to 5 of A–Z. */
export const ADMISSION_PREFIX_PATTERN = /^[A-Z]{1,5}$/;

/** Digits after the letters; numbers past 9999 simply grow longer. */
const NUMBER_WIDTH = 4;

/**
 * The letters used until a school picks its own: the initials of its name,
 * e.g. "Kilimani High School" → KHS. A one-word name uses its first three
 * letters, e.g. "Starehe" → STA.
 */
export function defaultAdmissionPrefix(schoolName: string): string {
  const words = schoolName
    .toUpperCase()
    .replace(/[^A-Z]+/g, ' ')
    .split(' ')
    .filter(Boolean);
  const initials = words
    .map((word) => word[0])
    .join('')
    .slice(0, 5);
  if (initials.length >= 2) return initials;
  return (words[0] ?? '').slice(0, 3) || 'ADM';
}

export function formatAdmissionNumber(prefix: string, n: number): string {
  return `${prefix}-${String(n).padStart(NUMBER_WIDTH, '0')}`;
}

type Db = Pick<Prisma.TransactionClient, 'tenant' | 'student'>;

export interface AdmissionNumbering {
  /** The letters in use. */
  prefix: string;
  /** True while the school has not chosen letters (its initials are used). */
  isDefault: boolean;
  /** The number the next admitted student will most likely get. */
  next: string;
}

/**
 * Assigns admission numbers: the school's letters, a dash and the next number
 * from its counter (KHS-0042). Numbers already taken, say by an imported
 * student, are skipped, so assigning never fails on a clash.
 */
@Injectable()
export class AdmissionNumbersService {
  constructor(private readonly prisma: PrismaService) {}

  async describe(tenantId: string): Promise<AdmissionNumbering> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { name: true, admissionPrefix: true, admissionCounter: true },
    });
    if (!tenant) throw new NotFoundException('School not found');
    const prefix =
      tenant.admissionPrefix ?? defaultAdmissionPrefix(tenant.name);
    const n = await this.firstFree(
      this.prisma,
      tenantId,
      prefix,
      tenant.admissionCounter + 1,
    );
    return {
      prefix,
      isDefault: tenant.admissionPrefix === null,
      next: formatAdmissionNumber(prefix, n),
    };
  }

  /** Sets the school's letters; an empty value goes back to its initials. */
  async setPrefix(tenantId: string, raw: string): Promise<AdmissionNumbering> {
    const prefix = raw.trim().toUpperCase();
    if (prefix && !ADMISSION_PREFIX_PATTERN.test(prefix)) {
      throw new BadRequestException('Use 1 to 5 letters, A to Z');
    }
    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { admissionPrefix: prefix || null },
    });
    return this.describe(tenantId);
  }

  /**
   * Takes the next free number. Run it inside the transaction that creates
   * the student: the counter update locks the school's row until that
   * transaction ends, so two admissions at once can't get the same number.
   */
  async assign(tx: Db, tenantId: string): Promise<string> {
    const tenant = await tx.tenant.update({
      where: { id: tenantId },
      data: { admissionCounter: { increment: 1 } },
      select: { name: true, admissionPrefix: true, admissionCounter: true },
    });
    const prefix =
      tenant.admissionPrefix ?? defaultAdmissionPrefix(tenant.name);
    const n = await this.firstFree(
      tx,
      tenantId,
      prefix,
      tenant.admissionCounter,
    );
    if (n !== tenant.admissionCounter) {
      await tx.tenant.update({
        where: { id: tenantId },
        data: { admissionCounter: n },
      });
    }
    return formatAdmissionNumber(prefix, n);
  }

  /** `from`, or if that number is taken, one past the highest in use. */
  private async firstFree(
    db: Db,
    tenantId: string,
    prefix: string,
    from: number,
  ) {
    // Removed students keep their number, so they count as taken too.
    const taken = await db.student.findFirst({
      where: { tenantId, admissionNumber: formatAdmissionNumber(prefix, from) },
      select: { id: true },
    });
    if (!taken) return from;

    const used = await db.student.findMany({
      where: { tenantId, admissionNumber: { startsWith: `${prefix}-` } },
      select: { admissionNumber: true },
    });
    const highest = used.reduce((max, { admissionNumber }) => {
      const digits = admissionNumber.slice(prefix.length + 1);
      return /^\d+$/.test(digits) ? Math.max(max, Number(digits)) : max;
    }, from);
    return highest + 1;
  }
}
