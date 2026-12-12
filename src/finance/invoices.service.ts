import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { FeeFrequency, InvoiceStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateInvoiceDto,
  GenerateInvoicesDto,
  InvoiceLineDto,
  UpdateInvoiceDto,
} from './dto/invoice.dto';
import { money, sum, ZERO } from './money';
import { Db, StudentAccountsService } from './student-accounts.service';

const invoiceListSelect = {
  id: true,
  invoiceNumber: true,
  status: true,
  issueDate: true,
  dueDate: true,
  total: true,
  amountPaid: true,
  balance: true,
  student: {
    select: {
      id: true,
      admissionNumber: true,
      firstName: true,
      lastName: true,
    },
  },
  academicYear: { select: { id: true, name: true } },
  term: { select: { id: true, name: true } },
} satisfies Prisma.InvoiceSelect;

const invoiceDetailSelect = {
  ...invoiceListSelect,
  subtotal: true,
  discountTotal: true,
  notes: true,
  externalId: true,
  sourceSystem: true,
  createdAt: true,
  lines: {
    select: {
      id: true,
      description: true,
      category: true,
      quantity: true,
      unitAmount: true,
      discount: true,
      amount: true,
      feeItemId: true,
    },
    orderBy: { createdAt: 'asc' },
  },
  allocations: {
    select: {
      id: true,
      amount: true,
      payment: {
        select: {
          id: true,
          receiptNumber: true,
          paidOn: true,
          method: true,
          status: true,
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  },
} satisfies Prisma.InvoiceSelect;

/** Statuses whose money still counts toward what a student owes. */
const LIVE_STATUSES: InvoiceStatus[] = [
  InvoiceStatus.DRAFT,
  InvoiceStatus.ISSUED,
  InvoiceStatus.PARTIALLY_PAID,
  InvoiceStatus.PAID,
];

@Injectable()
export class InvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: StudentAccountsService,
  ) {}

  async list(
    tenantId: string,
    filters: {
      studentId?: string;
      academicYearId?: string;
      termId?: string;
      status?: InvoiceStatus;
      unpaidOnly?: boolean;
      take?: number;
      skip?: number;
    },
  ) {
    const take = Math.min(filters.take ?? 50, 200);
    const where: Prisma.InvoiceWhereInput = {
      tenantId,
      deletedAt: null,
      ...(filters.studentId ? { studentId: filters.studentId } : {}),
      ...(filters.academicYearId
        ? { academicYearId: filters.academicYearId }
        : {}),
      ...(filters.termId ? { termId: filters.termId } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.unpaidOnly
        ? { balance: { gt: 0 }, status: { not: InvoiceStatus.VOID } }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.invoice.findMany({
        where,
        select: invoiceListSelect,
        orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }],
        take,
        skip: filters.skip ?? 0,
      }),
      this.prisma.invoice.count({ where }),
    ]);
    return { items, total };
  }

  async get(tenantId: string, id: string) {
    const invoice = await this.prisma.invoice.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: invoiceDetailSelect,
    });
    if (!invoice) throw new NotFoundException('Invoice not found');
    return invoice;
  }

  async create(tenantId: string, dto: CreateInvoiceDto) {
    const student = await this.prisma.student.findFirst({
      where: { id: dto.studentId, tenantId, deletedAt: null },
      select: { id: true },
    });
    if (!student) throw new NotFoundException('Student not found');
    await this.assertYearAndTerm(tenantId, dto.academicYearId, dto.termId);

    return this.prisma.$transaction(async (tx) => {
      const invoiceNumber =
        dto.invoiceNumber?.trim() || (await this.nextInvoiceNumber(tx, tenantId));
      await this.assertNumberFree(tx, tenantId, invoiceNumber);

      const lines = dto.lines.map((line) => this.lineData(tenantId, line));
      const totals = this.totalsFor(lines);

      const invoice = await tx.invoice.create({
        data: {
          tenantId,
          studentId: dto.studentId,
          academicYearId: dto.academicYearId,
          termId: dto.termId ?? null,
          invoiceNumber,
          issueDate: new Date(dto.issueDate),
          dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
          notes: dto.notes?.trim() ?? null,
          ...totals,
          amountPaid: ZERO,
          balance: totals.total,
          lines: { create: lines },
        },
        select: invoiceDetailSelect,
      });

      await this.accounts.recompute(tx, tenantId, dto.studentId);
      return invoice;
    });
  }

  async update(tenantId: string, id: string, dto: UpdateInvoiceDto) {
    const existing = await this.prisma.invoice.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: { id: true, status: true, studentId: true },
    });
    if (!existing) throw new NotFoundException('Invoice not found');

    // Re-pricing a bill a student has already been given (or partly paid) would
    // silently change what they owe — reissue instead.
    if (dto.lines && existing.status !== InvoiceStatus.DRAFT) {
      throw new BadRequestException(
        `Lines can only be edited while the invoice is DRAFT (this one is ${existing.status})`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      let totals: ReturnType<InvoicesService['totalsFor']> | null = null;

      if (dto.lines) {
        const lines = dto.lines.map((line) => this.lineData(tenantId, line));
        totals = this.totalsFor(lines);
        await tx.invoiceLine.deleteMany({ where: { invoiceId: id } });
        await tx.invoiceLine.createMany({
          data: lines.map((line) => ({ ...line, invoiceId: id })),
        });
      }

      const invoice = await tx.invoice.update({
        where: { id, tenantId },
        data: {
          ...(dto.dueDate !== undefined
            ? { dueDate: dto.dueDate ? new Date(dto.dueDate) : null }
            : {}),
          ...(dto.notes !== undefined ? { notes: dto.notes?.trim() ?? null } : {}),
          ...(totals ? { ...totals, balance: totals.total } : {}),
        },
        select: invoiceDetailSelect,
      });

      if (totals) await this.accounts.recompute(tx, tenantId, existing.studentId);
      return invoice;
    });
  }

  /** Issue a DRAFT (it becomes owed) or void any live invoice. */
  async setStatus(tenantId: string, id: string, status: InvoiceStatus) {
    const invoice = await this.prisma.invoice.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: { id: true, status: true, studentId: true, amountPaid: true },
    });
    if (!invoice) throw new NotFoundException('Invoice not found');

    if (status === InvoiceStatus.ISSUED) {
      if (invoice.status !== InvoiceStatus.DRAFT) {
        throw new BadRequestException(
          `Only a DRAFT invoice can be issued (this one is ${invoice.status})`,
        );
      }
    } else if (status === InvoiceStatus.VOID) {
      // Voiding with money on it would orphan the allocations and silently
      // hand the student a credit; the payment must be unallocated first.
      if (invoice.amountPaid.greaterThan(ZERO)) {
        throw new ConflictException(
          'Unallocate the payments on this invoice before voiding it',
        );
      }
    } else {
      throw new BadRequestException(
        'Status can only be set to ISSUED or VOID; paid states follow the payments',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.invoice.update({
        where: { id, tenantId },
        data: { status, ...(status === InvoiceStatus.VOID ? { balance: ZERO } : {}) },
        select: invoiceDetailSelect,
      });
      await this.accounts.recompute(tx, tenantId, invoice.studentId);
      return updated;
    });
  }

  async remove(tenantId: string, id: string) {
    const invoice = await this.prisma.invoice.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: { id: true, status: true, studentId: true, amountPaid: true },
    });
    if (!invoice) throw new NotFoundException('Invoice not found');
    if (invoice.amountPaid.greaterThan(ZERO)) {
      throw new ConflictException('An invoice with payments cannot be deleted');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.invoice.update({
        where: { id, tenantId },
        data: { deletedAt: new Date(), status: InvoiceStatus.VOID, balance: ZERO },
      });
      await this.accounts.recompute(tx, tenantId, invoice.studentId);
    });
    return { deleted: true };
  }

  /**
   * Bill an entire class off the grade's fee structure. Students already
   * invoiced for the same year+term are skipped rather than double-billed, so
   * the endpoint is safe to re-run after adding a late admission.
   */
  async generateForClass(tenantId: string, dto: GenerateInvoicesDto) {
    const klass = await this.prisma.class.findFirst({
      where: { id: dto.classId, tenantId, deletedAt: null },
      select: { id: true, campusId: true, gradeId: true, name: true },
    });
    if (!klass) throw new NotFoundException('Class not found');
    await this.assertYearAndTerm(tenantId, dto.academicYearId, dto.termId);

    // Grade-specific structure wins over the campus-wide one.
    const structures = await this.prisma.feeStructure.findMany({
      where: {
        tenantId,
        deletedAt: null,
        isActive: true,
        academicYearId: dto.academicYearId,
        campusId: klass.campusId,
        OR: [{ gradeId: klass.gradeId }, { gradeId: null }],
      },
      select: {
        id: true,
        gradeId: true,
        items: {
          select: {
            id: true,
            name: true,
            category: true,
            amount: true,
            frequency: true,
            termId: true,
            isMandatory: true,
          },
        },
      },
    });
    const structure =
      structures.find((s) => s.gradeId === klass.gradeId) ?? structures[0];
    if (!structure) {
      throw new NotFoundException(
        `No active fee structure for this class's grade in the selected year`,
      );
    }

    const billable = structure.items.filter((item) => {
      if (!item.isMandatory) return false;
      if (item.frequency === FeeFrequency.PER_TERM) {
        // An item pinned to another term isn't due in this one.
        return !item.termId || item.termId === dto.termId;
      }
      // ONCE and PER_YEAR items belong on the year's first bill only, which is
      // the caller's choice of term — bill them when no term is narrowed.
      return !dto.termId || item.frequency === FeeFrequency.PER_YEAR;
    });
    if (billable.length === 0) {
      throw new BadRequestException(
        'The fee structure has no mandatory items due for this term',
      );
    }

    const enrollments = await this.prisma.enrollment.findMany({
      where: {
        tenantId,
        classId: dto.classId,
        academicYearId: dto.academicYearId,
        status: 'ENROLLED',
      },
      select: { studentId: true },
    });
    if (enrollments.length === 0) {
      throw new BadRequestException('No enrolled students in this class');
    }

    const studentIds = enrollments.map((e) => e.studentId);
    const alreadyBilled = await this.prisma.invoice.findMany({
      where: {
        tenantId,
        studentId: { in: studentIds },
        academicYearId: dto.academicYearId,
        termId: dto.termId ?? null,
        deletedAt: null,
        status: { not: InvoiceStatus.VOID },
      },
      select: { studentId: true },
    });
    const skip = new Set(alreadyBilled.map((i) => i.studentId));
    const targets = studentIds.filter((id) => !skip.has(id));

    const lines = billable.map((item) =>
      this.lineData(tenantId, {
        description: item.name,
        category: item.category,
        quantity: 1,
        unitAmount: Number(item.amount),
        discount: 0,
        feeItemId: item.id,
      }),
    );
    const totals = this.totalsFor(lines);

    const created = await this.prisma.$transaction(async (tx) => {
      let seq = await this.nextInvoiceSequence(tx, tenantId);
      const ids: string[] = [];

      for (const studentId of targets) {
        const invoice = await tx.invoice.create({
          data: {
            tenantId,
            studentId,
            academicYearId: dto.academicYearId,
            termId: dto.termId ?? null,
            invoiceNumber: this.formatInvoiceNumber(seq++),
            issueDate: new Date(dto.issueDate),
            dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
            status: InvoiceStatus.ISSUED,
            ...totals,
            amountPaid: ZERO,
            balance: totals.total,
            lines: { create: lines },
          },
          select: { id: true },
        });
        ids.push(invoice.id);
        await this.accounts.recompute(tx, tenantId, studentId);
      }
      return ids;
    });

    return {
      class: { id: klass.id, name: klass.name },
      feeStructureId: structure.id,
      created: created.length,
      skipped: skip.size,
      amountEach: totals.total,
      invoiceIds: created,
    };
  }

  // ---------------------------------------------------------------- helpers

  private lineData(tenantId: string, line: InvoiceLineDto) {
    const quantity = money(line.quantity ?? 1);
    const unitAmount = money(line.unitAmount);
    const discount = money(line.discount ?? 0);
    const gross = quantity.times(unitAmount);
    if (discount.greaterThan(gross)) {
      throw new BadRequestException(
        `Discount on "${line.description}" exceeds the line amount`,
      );
    }
    return {
      tenantId,
      description: line.description.trim(),
      category: line.category ?? 'OTHER',
      quantity,
      unitAmount,
      discount,
      amount: money(gross.minus(discount)),
      feeItemId: line.feeItemId ?? null,
    };
  }

  private totalsFor(lines: { quantity: Prisma.Decimal; unitAmount: Prisma.Decimal; discount: Prisma.Decimal; amount: Prisma.Decimal }[]) {
    const subtotal = money(sum(lines.map((l) => l.quantity.times(l.unitAmount))));
    const discountTotal = money(sum(lines.map((l) => l.discount)));
    return { subtotal, discountTotal, total: money(subtotal.minus(discountTotal)) };
  }

  private async assertYearAndTerm(
    tenantId: string,
    academicYearId: string,
    termId?: string,
  ) {
    const year = await this.prisma.academicYear.findFirst({
      where: { id: academicYearId, tenantId },
      select: { id: true },
    });
    if (!year) throw new NotFoundException('Academic year not found');

    if (termId) {
      const term = await this.prisma.academicTerm.findFirst({
        where: { id: termId, academicYearId },
        select: { id: true },
      });
      if (!term) {
        throw new BadRequestException(
          'Term does not belong to the given academic year',
        );
      }
    }
  }

  private async assertNumberFree(db: Db, tenantId: string, invoiceNumber: string) {
    const clash = await db.invoice.findFirst({
      where: { tenantId, invoiceNumber },
      select: { id: true },
    });
    if (clash) {
      throw new ConflictException(`Invoice number ${invoiceNumber} is already used`);
    }
  }

  private formatInvoiceNumber(sequence: number): string {
    return `INV-${String(sequence).padStart(6, '0')}`;
  }

  /**
   * Next free sequence for this tenant. Derived from the highest existing
   * INV-nnnnnn rather than a counter table; the unique index on
   * (tenantId, invoiceNumber) is what actually guarantees no duplicate, so a
   * racing request fails loudly instead of reusing a number.
   */
  private async nextInvoiceSequence(db: Db, tenantId: string): Promise<number> {
    const latest = await db.invoice.findFirst({
      where: { tenantId, invoiceNumber: { startsWith: 'INV-' } },
      select: { invoiceNumber: true },
      orderBy: { invoiceNumber: 'desc' },
    });
    if (!latest) return 1;
    const parsed = Number.parseInt(latest.invoiceNumber.slice(4), 10);
    return Number.isFinite(parsed) ? parsed + 1 : 1;
  }

  private async nextInvoiceNumber(db: Db, tenantId: string): Promise<string> {
    return this.formatInvoiceNumber(await this.nextInvoiceSequence(db, tenantId));
  }
}
