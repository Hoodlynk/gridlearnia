import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InvoiceStatus, PaymentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  AllocatePaymentDto,
  AllocationDto,
  CreatePaymentDto,
  UpdatePaymentDto,
} from './dto/payment.dto';
import { money, sum, ZERO } from './money';
import { Db, StudentAccountsService } from './student-accounts.service';

const paymentListSelect = {
  id: true,
  receiptNumber: true,
  amount: true,
  allocatedAmount: true,
  method: true,
  status: true,
  paidOn: true,
  reference: true,
  student: {
    select: {
      id: true,
      admissionNumber: true,
      firstName: true,
      lastName: true,
    },
  },
} satisfies Prisma.PaymentSelect;

const paymentDetailSelect = {
  ...paymentListSelect,
  bankName: true,
  payerName: true,
  notes: true,
  externalId: true,
  sourceSystem: true,
  recordedBy: true,
  createdAt: true,
  allocations: {
    select: {
      id: true,
      amount: true,
      invoice: {
        select: {
          id: true,
          invoiceNumber: true,
          total: true,
          balance: true,
          status: true,
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  },
} satisfies Prisma.PaymentSelect;

/** Payments whose money no longer counts — allocations are released. */
const DEAD_PAYMENT_STATUSES: PaymentStatus[] = [
  PaymentStatus.BOUNCED,
  PaymentStatus.REVERSED,
];

/** Invoices that can still receive money. */
const PAYABLE: InvoiceStatus[] = [
  InvoiceStatus.ISSUED,
  InvoiceStatus.PARTIALLY_PAID,
];

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: StudentAccountsService,
  ) {}

  async list(
    tenantId: string,
    filters: {
      studentId?: string;
      method?: string;
      status?: PaymentStatus;
      from?: string;
      to?: string;
      take?: number;
      skip?: number;
    },
  ) {
    const take = Math.min(filters.take ?? 50, 200);
    const where: Prisma.PaymentWhereInput = {
      tenantId,
      deletedAt: null,
      ...(filters.studentId ? { studentId: filters.studentId } : {}),
      ...(filters.method ? { method: filters.method as never } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.from || filters.to
        ? {
            paidOn: {
              ...(filters.from ? { gte: new Date(filters.from) } : {}),
              ...(filters.to ? { lte: new Date(filters.to) } : {}),
            },
          }
        : {}),
    };

    const [items, total, totals] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        select: paymentListSelect,
        orderBy: [{ paidOn: 'desc' }, { createdAt: 'desc' }],
        take,
        skip: filters.skip ?? 0,
      }),
      this.prisma.payment.count({ where }),
      this.prisma.payment.aggregate({ where, _sum: { amount: true } }),
    ]);
    return { items, total, totalAmount: totals._sum.amount ?? ZERO };
  }

  async get(tenantId: string, id: string) {
    const payment = await this.prisma.payment.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: paymentDetailSelect,
    });
    if (!payment) throw new NotFoundException('Payment not found');
    return payment;
  }

  async create(tenantId: string, dto: CreatePaymentDto, recordedBy?: string) {
    const student = await this.prisma.student.findFirst({
      where: { id: dto.studentId, tenantId, deletedAt: null },
      select: { id: true },
    });
    if (!student) throw new NotFoundException('Student not found');

    const amount = money(dto.amount);

    return this.prisma.$transaction(async (tx) => {
      const receiptNumber =
        dto.receiptNumber?.trim() || (await this.nextReceiptNumber(tx, tenantId));
      const clash = await tx.payment.findFirst({
        where: { tenantId, receiptNumber },
        select: { id: true },
      });
      if (clash) {
        throw new ConflictException(`Receipt ${receiptNumber} is already used`);
      }

      const payment = await tx.payment.create({
        data: {
          tenantId,
          studentId: dto.studentId,
          receiptNumber,
          amount,
          allocatedAmount: ZERO,
          paidOn: new Date(dto.paidOn),
          method: dto.method ?? 'CASH',
          status: dto.status ?? PaymentStatus.CLEARED,
          reference: dto.reference?.trim() ?? null,
          bankName: dto.bankName?.trim() ?? null,
          payerName: dto.payerName?.trim() ?? null,
          notes: dto.notes?.trim() ?? null,
          recordedBy: recordedBy ?? null,
        },
        select: { id: true },
      });

      const allocations =
        dto.allocations && dto.allocations.length > 0
          ? dto.allocations
          : dto.autoAllocate !== false
            ? await this.planAutoAllocation(tx, tenantId, dto.studentId, amount)
            : [];

      if (allocations.length > 0) {
        await this.applyAllocations(tx, tenantId, payment.id, allocations);
      }

      await this.accounts.recompute(tx, tenantId, dto.studentId);

      return tx.payment.findUniqueOrThrow({
        where: { id: payment.id, tenantId },
        select: paymentDetailSelect,
      });
    });
  }

  async update(tenantId: string, id: string, dto: UpdatePaymentDto) {
    const payment = await this.prisma.payment.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: { id: true, studentId: true, status: true },
    });
    if (!payment) throw new NotFoundException('Payment not found');

    return this.prisma.$transaction(async (tx) => {
      // A bounced or reversed payment is no longer money: drop its allocations
      // so the invoices it was settling go back to being owed.
      const nowDead =
        dto.status !== undefined &&
        dto.status !== payment.status &&
        DEAD_PAYMENT_STATUSES.includes(dto.status);

      if (nowDead) {
        await this.clearAllocations(tx, tenantId, id);
      }

      const updated = await tx.payment.update({
        where: { id, tenantId },
        data: {
          ...(dto.status !== undefined ? { status: dto.status } : {}),
          ...(dto.reference !== undefined
            ? { reference: dto.reference?.trim() ?? null }
            : {}),
          ...(dto.notes !== undefined ? { notes: dto.notes?.trim() ?? null } : {}),
          ...(nowDead ? { allocatedAmount: ZERO } : {}),
        },
        select: paymentDetailSelect,
      });

      await this.accounts.recompute(tx, tenantId, payment.studentId);
      return updated;
    });
  }

  /** Replace a payment's allocation split. */
  async allocate(tenantId: string, id: string, dto: AllocatePaymentDto) {
    const payment = await this.prisma.payment.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: { id: true, studentId: true, amount: true, status: true },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    if (DEAD_PAYMENT_STATUSES.includes(payment.status)) {
      throw new BadRequestException(
        `A ${payment.status} payment cannot be allocated`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await this.clearAllocations(tx, tenantId, id);
      await this.applyAllocations(tx, tenantId, id, dto.allocations);
      await this.accounts.recompute(tx, tenantId, payment.studentId);
      return tx.payment.findUniqueOrThrow({
        where: { id, tenantId },
        select: paymentDetailSelect,
      });
    });
  }

  async remove(tenantId: string, id: string) {
    const payment = await this.prisma.payment.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: { id: true, studentId: true },
    });
    if (!payment) throw new NotFoundException('Payment not found');

    await this.prisma.$transaction(async (tx) => {
      await this.clearAllocations(tx, tenantId, id);
      await tx.payment.update({
        where: { id, tenantId },
        data: { deletedAt: new Date(), allocatedAmount: ZERO },
      });
      await this.accounts.recompute(tx, tenantId, payment.studentId);
    });
    return { deleted: true };
  }

  // ---------------------------------------------------------------- helpers

  /** Oldest invoice first — the convention a bursar expects from a receipt. */
  private async planAutoAllocation(
    db: Db,
    tenantId: string,
    studentId: string,
    amount: Prisma.Decimal,
  ): Promise<AllocationDto[]> {
    const invoices = await db.invoice.findMany({
      where: {
        tenantId,
        studentId,
        deletedAt: null,
        status: { in: PAYABLE },
        balance: { gt: 0 },
      },
      select: { id: true, balance: true },
      orderBy: [{ issueDate: 'asc' }, { createdAt: 'asc' }],
    });

    const plan: AllocationDto[] = [];
    let left = amount;
    for (const invoice of invoices) {
      if (left.lessThanOrEqualTo(ZERO)) break;
      const take = Prisma.Decimal.min(left, invoice.balance);
      plan.push({ invoiceId: invoice.id, amount: Number(take) });
      left = left.minus(take);
    }
    // Anything left over stays unallocated — the student is in credit.
    return plan;
  }

  private async applyAllocations(
    db: Db,
    tenantId: string,
    paymentId: string,
    allocations: AllocationDto[],
  ) {
    const payment = await db.payment.findUniqueOrThrow({
      where: { id: paymentId, tenantId },
      select: { amount: true, studentId: true },
    });

    const total = money(sum(allocations.map((a) => a.amount)));
    if (total.greaterThan(payment.amount)) {
      throw new BadRequestException(
        `Allocations (${total}) exceed the payment amount (${payment.amount})`,
      );
    }

    const invoiceIds = allocations.map((a) => a.invoiceId);
    if (new Set(invoiceIds).size !== invoiceIds.length) {
      throw new BadRequestException('An invoice is listed twice in the allocation');
    }

    const invoices = await db.invoice.findMany({
      where: { id: { in: invoiceIds }, tenantId, deletedAt: null },
      select: {
        id: true,
        studentId: true,
        status: true,
        total: true,
        amountPaid: true,
      },
    });
    if (invoices.length !== invoiceIds.length) {
      throw new NotFoundException('One or more invoices were not found');
    }

    for (const allocation of allocations) {
      const invoice = invoices.find((i) => i.id === allocation.invoiceId)!;
      // Money follows the student — allocating across students would make one
      // child's fees settle another's bill.
      if (invoice.studentId !== payment.studentId) {
        throw new BadRequestException(
          `Invoice ${invoice.id} belongs to a different student`,
        );
      }
      if (invoice.status === InvoiceStatus.VOID) {
        throw new BadRequestException(`Invoice ${invoice.id} is void`);
      }

      const amount = money(allocation.amount);
      const remaining = invoice.total.minus(invoice.amountPaid);
      if (amount.greaterThan(remaining)) {
        throw new BadRequestException(
          `Allocating ${amount} to invoice ${invoice.id} exceeds its ${remaining} balance`,
        );
      }

      await db.paymentAllocation.create({
        data: { tenantId, paymentId, invoiceId: invoice.id, amount },
      });
      await this.refreshInvoice(db, tenantId, invoice.id);
    }

    await db.payment.update({
      where: { id: paymentId, tenantId },
      data: { allocatedAmount: total },
    });
  }

  /** Drop every allocation on a payment and re-settle the invoices it touched. */
  private async clearAllocations(db: Db, tenantId: string, paymentId: string) {
    const existing = await db.paymentAllocation.findMany({
      where: { paymentId, tenantId },
      select: { invoiceId: true },
    });
    if (existing.length === 0) return;

    await db.paymentAllocation.deleteMany({ where: { paymentId, tenantId } });
    for (const invoiceId of new Set(existing.map((a) => a.invoiceId))) {
      await this.refreshInvoice(db, tenantId, invoiceId);
    }
    await db.payment.update({
      where: { id: paymentId, tenantId },
      data: { allocatedAmount: ZERO },
    });
  }

  /**
   * Re-derive an invoice's paid/balance/status from its live allocations.
   * Allocations from dead payments are ignored, which is what makes a bounced
   * cheque put the invoice back into arrears.
   */
  private async refreshInvoice(
    db: Db,
    tenantId: string,
    invoiceId: string,
  ) {
    const invoice = await db.invoice.findUniqueOrThrow({
      where: { id: invoiceId, tenantId },
      select: { id: true, total: true, status: true },
    });

    const paid = await db.paymentAllocation.aggregate({
      where: {
        invoiceId,
        payment: {
          deletedAt: null,
          status: { in: [PaymentStatus.CLEARED, PaymentStatus.PENDING] },
        },
      },
      _sum: { amount: true },
    });

    const amountPaid = money(paid._sum.amount ?? ZERO);
    const balance = money(invoice.total.minus(amountPaid));

    let status = invoice.status;
    if (invoice.status !== InvoiceStatus.VOID && invoice.status !== InvoiceStatus.DRAFT) {
      status = balance.lessThanOrEqualTo(ZERO)
        ? InvoiceStatus.PAID
        : amountPaid.greaterThan(ZERO)
          ? InvoiceStatus.PARTIALLY_PAID
          : InvoiceStatus.ISSUED;
    }

    await db.invoice.update({
      where: { id: invoiceId, tenantId },
      data: { amountPaid, balance, status },
    });
  }

  private async nextReceiptNumber(db: Db, tenantId: string): Promise<string> {
    const latest = await db.payment.findFirst({
      where: { tenantId, receiptNumber: { startsWith: 'RCP-' } },
      select: { receiptNumber: true },
      orderBy: { receiptNumber: 'desc' },
    });
    const next = latest
      ? (Number.parseInt(latest.receiptNumber.slice(4), 10) || 0) + 1
      : 1;
    return `RCP-${String(next).padStart(6, '0')}`;
  }
}
