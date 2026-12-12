import { Injectable, NotFoundException } from '@nestjs/common';
import { InvoiceStatus, Prisma, PaymentStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { money, ZERO } from './money';

/** Anything that can run a query — the client or an interactive transaction. */
export type Db = Prisma.TransactionClient | PrismaService;

/**
 * The student's running balance. Every invoice and payment write calls
 * {@link recompute} inside its own transaction, so `student_accounts` is always
 * consistent with the ledger rather than being a periodically-refreshed cache.
 *
 * VOID invoices and BOUNCED/REVERSED payments are excluded — a voided bill is
 * not owed and a bounced cheque was never money.
 */
@Injectable()
export class StudentAccountsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Rebuild one student's totals from the underlying rows.
   * Must be called with the same `db` as the mutation that triggered it, or the
   * recompute reads a pre-write snapshot and lands a stale balance.
   */
  async recompute(db: Db, tenantId: string, studentId: string) {
    const [invoiced, paid, existing] = await Promise.all([
      db.invoice.aggregate({
        where: {
          tenantId,
          studentId,
          deletedAt: null,
          status: { not: InvoiceStatus.VOID },
        },
        _sum: { total: true },
      }),
      db.payment.aggregate({
        where: {
          tenantId,
          studentId,
          deletedAt: null,
          status: { in: [PaymentStatus.CLEARED, PaymentStatus.PENDING] },
        },
        _sum: { amount: true },
      }),
      db.studentAccount.findUnique({ where: { studentId, tenantId } }),
    ]);

    const openingBalance = existing?.openingBalance ?? ZERO;
    const totalInvoiced = money(invoiced._sum.total ?? ZERO);
    const totalPaid = money(paid._sum.amount ?? ZERO);
    const balance = money(openingBalance.plus(totalInvoiced).minus(totalPaid));

    return db.studentAccount.upsert({
      where: { studentId, tenantId },
      create: {
        tenantId,
        studentId,
        openingBalance,
        totalInvoiced,
        totalPaid,
        balance,
      },
      update: { totalInvoiced, totalPaid, balance },
    });
  }

  /**
   * Set the carried-forward balance from the school's previous system. Kept
   * apart from invoices so a migrated debt is never mistaken for a bill
   * GridLearnia raised, and so re-running an import cannot double-count it.
   */
  async setOpeningBalance(
    db: Db,
    tenantId: string,
    studentId: string,
    openingBalance: Prisma.Decimal,
  ) {
    await db.studentAccount.upsert({
      where: { studentId, tenantId },
      create: { tenantId, studentId, openingBalance, balance: openingBalance },
      update: { openingBalance },
    });
    return this.recompute(db, tenantId, studentId);
  }

  async get(tenantId: string, studentId: string) {
    const student = await this.prisma.student.findFirst({
      where: { id: studentId, tenantId, deletedAt: null },
      select: {
        id: true,
        admissionNumber: true,
        firstName: true,
        lastName: true,
      },
    });
    if (!student) throw new NotFoundException('Student not found');

    // A student with no finance activity yet has no row — report zeros rather
    // than 404, so the UI can render an account page for anyone.
    const account = await this.prisma.studentAccount.findUnique({
      where: { studentId, tenantId },
    });

    return {
      student,
      openingBalance: account?.openingBalance ?? ZERO,
      totalInvoiced: account?.totalInvoiced ?? ZERO,
      totalPaid: account?.totalPaid ?? ZERO,
      balance: account?.balance ?? ZERO,
      updatedAt: account?.updatedAt ?? null,
    };
  }

  /** Outstanding-balance roster, biggest debtor first. */
  async list(
    tenantId: string,
    filters: { campusId?: string; minBalance?: number; take?: number },
  ) {
    const take = Math.min(filters.take ?? 100, 500);
    return this.prisma.studentAccount.findMany({
      where: {
        tenantId,
        ...(filters.minBalance !== undefined
          ? { balance: { gte: filters.minBalance } }
          : {}),
        student: {
          deletedAt: null,
          ...(filters.campusId ? { campusId: filters.campusId } : {}),
        },
      },
      select: {
        studentId: true,
        openingBalance: true,
        totalInvoiced: true,
        totalPaid: true,
        balance: true,
        student: {
          select: {
            admissionNumber: true,
            firstName: true,
            lastName: true,
            campus: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { balance: 'desc' },
      take,
    });
  }
}
