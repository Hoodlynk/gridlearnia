import { FeeCategory, ImportEntity, ImportMode, InvoiceStatus, Prisma } from '@prisma/client';
import { money, sum, ZERO } from '../../finance/money';
import { FieldReader } from './fields';
import { STUDENT_REF_ALIASES, resolveStudentId } from './student-ref';
import {
  CommitResult,
  Db,
  EntityImporter,
  ImportContext,
  ValidationResult,
} from './types';

const CATEGORY_LOOKUP: Record<string, FeeCategory> = {
  tuition: FeeCategory.TUITION,
  fees: FeeCategory.TUITION,
  schoolfees: FeeCategory.TUITION,
  admission: FeeCategory.ADMISSION,
  registration: FeeCategory.ADMISSION,
  transport: FeeCategory.TRANSPORT,
  bus: FeeCategory.TRANSPORT,
  boarding: FeeCategory.BOARDING,
  hostel: FeeCategory.BOARDING,
  meals: FeeCategory.MEALS,
  lunch: FeeCategory.MEALS,
  food: FeeCategory.MEALS,
  uniform: FeeCategory.UNIFORM,
  activity: FeeCategory.ACTIVITY,
  activities: FeeCategory.ACTIVITY,
  exam: FeeCategory.EXAM,
  exams: FeeCategory.EXAM,
  development: FeeCategory.DEVELOPMENT,
  other: FeeCategory.OTHER,
};

/**
 * Historical bills.
 *
 * One row is one charge. Rows sharing an invoiceNumber are folded into a single
 * invoice with several lines, which is how a flat export from an old system
 * actually looks. Migrated invoices land as ISSUED with their money already
 * owed — a DRAFT would be invisible to the balance the school is trying to
 * carry across.
 */
export const invoicesImporter: EntityImporter = {
  entity: ImportEntity.INVOICES,
  label: 'Invoices',
  description:
    'Outstanding and historical bills. Rows sharing an invoice number become one multi-line invoice.',
  requires: { academicYear: true },
  columns: [
    { name: 'admissionNumber', aliases: STUDENT_REF_ALIASES.admissionNumber, required: true, description: 'Or use studentExternalId', example: 'ADM-2026-001' },
    { name: 'studentExternalId', aliases: STUDENT_REF_ALIASES.externalId, description: 'The id in your old system', example: '48213' },
    { name: 'invoiceNumber', aliases: ['invoice no', 'invoiceNo', 'bill no', 'reference'], required: true, description: 'Repeat it across rows to build a multi-line invoice', example: 'INV-2026-0412' },
    { name: 'externalId', aliases: ['invoice_external_id', 'invoiceExternalId', 'old invoice id'], description: 'The invoice id in your old system', example: 'BILL-99213' },
    { name: 'issueDate', aliases: ['invoice date', 'date', 'billed on'], required: true, description: 'YYYY-MM-DD or DD/MM/YYYY', example: '2026-01-10' },
    { name: 'dueDate', aliases: ['due date', 'due on'], description: 'YYYY-MM-DD or DD/MM/YYYY', example: '2026-02-10' },
    { name: 'description', aliases: ['item', 'particulars', 'narration'], required: true, description: 'What this line charges for', example: 'Tuition — Term 1' },
    { name: 'amount', aliases: ['line amount', 'charge', 'debit'], required: true, description: 'The line total', example: '45000' },
    { name: 'category', description: 'tuition, transport, boarding, meals, uniform, activity, exam, admission, development, other', example: 'tuition' },
    { name: 'notes', description: '', example: 'Carried over from Zeraki' },
  ],

  async validate(
    db: Db,
    ctx: ImportContext,
    raw: Record<string, string>,
  ): Promise<ValidationResult> {
    const f = new FieldReader(raw);

    const studentId = await resolveStudentId(db, ctx, f);
    const invoiceNumber = f.required('invoiceNumber', ['invoiceNumber', 'invoice no', 'invoiceNo', 'bill no', 'reference']);
    const externalId = f.optional(['invoiceExternalId', 'invoice_external_id', 'externalId', 'old invoice id']);
    const issueDate = f.date('issueDate', ['issueDate', 'invoice date', 'date', 'billed on'], { required: true });
    const dueDate = f.date('dueDate', ['dueDate', 'due date', 'due on']);
    const description = f.required('description', ['description', 'item', 'particulars', 'narration']);
    const amount = f.money('amount', ['amount', 'line amount', 'charge', 'debit'], { required: true });
    const category = f.enum('category', ['category', 'type'], CATEGORY_LOOKUP, {
      fallback: FeeCategory.OTHER,
    });
    const notes = f.optional(['notes', 'remark']);

    if (!f.ok) return { errors: f.errors };

    const existing = await db.invoice.findFirst({
      where: {
        tenantId: ctx.tenantId,
        deletedAt: null,
        OR: [
          ...(externalId ? [{ externalId }] : []),
          { invoiceNumber: invoiceNumber! },
        ],
      },
      select: { id: true, studentId: true },
    });

    // An invoice number that already belongs to a different child is a data
    // problem the school must fix — silently re-pointing it would move money.
    if (existing && existing.studentId !== studentId) {
      f.fail(
        'invoiceNumber',
        `invoice ${invoiceNumber} already exists for a different student`,
      );
      return { errors: f.errors };
    }

    return {
      errors: [],
      matchedId: existing?.id,
      normalized: {
        studentId,
        invoiceNumber,
        externalId: externalId ?? null,
        issueDate,
        dueDate: dueDate ?? null,
        description,
        category,
        amount: amount!.toString(),
        notes: notes ?? null,
      },
    };
  },

  async commit(
    db: Db,
    ctx: ImportContext,
    n: Record<string, unknown>,
  ): Promise<CommitResult> {
    const studentId = n.studentId as string;
    const invoiceNumber = n.invoiceNumber as string;
    const amount = new Prisma.Decimal(n.amount as string);

    // Re-resolve: an earlier row in this same commit may already have created
    // the invoice this line belongs to.
    let invoice = await db.invoice.findFirst({
      where: { tenantId: ctx.tenantId, invoiceNumber, deletedAt: null },
      select: { id: true },
    });

    if (invoice && ctx.mode === ImportMode.CREATE_ONLY) {
      // Only skip when this exact line is already on the bill; otherwise the
      // row is a further line of a multi-row invoice and must still be added.
      const duplicateLine = await db.invoiceLine.findFirst({
        where: {
          invoiceId: invoice.id,
          description: n.description as string,
          amount,
        },
        select: { id: true },
      });
      if (duplicateLine) return { targetId: invoice.id, skipped: true };
    }

    if (!invoice) {
      invoice = await db.invoice.create({
        data: {
          tenantId: ctx.tenantId,
          studentId,
          academicYearId: ctx.academicYearId!,
          termId: ctx.termId ?? null,
          invoiceNumber,
          externalId: (n.externalId as string | null) ?? null,
          sourceSystem: ctx.sourceSystem ?? null,
          status: InvoiceStatus.ISSUED,
          issueDate: n.issueDate as Date,
          dueDate: (n.dueDate as Date | null) ?? null,
          notes: (n.notes as string | null) ?? null,
        },
        select: { id: true },
      });
    }

    await db.invoiceLine.create({
      data: {
        tenantId: ctx.tenantId,
        invoiceId: invoice.id,
        description: n.description as string,
        category: n.category as FeeCategory,
        quantity: money(1),
        unitAmount: amount,
        discount: ZERO,
        amount,
      },
    });

    await recomputeInvoiceTotals(db, ctx.tenantId, invoice.id);
    await recomputeAccount(db, ctx.tenantId, studentId);

    return { targetId: invoice.id };
  },
};

/** Re-derive an invoice's money from its lines and live allocations. */
export const recomputeInvoiceTotals = async (
  db: Db,
  tenantId: string,
  invoiceId: string,
) => {
  const [lines, invoice, paid] = await Promise.all([
    db.invoiceLine.findMany({
      where: { invoiceId },
      select: { quantity: true, unitAmount: true, discount: true },
    }),
    db.invoice.findUniqueOrThrow({
      where: { id: invoiceId, tenantId },
      select: { status: true },
    }),
    db.paymentAllocation.aggregate({
      where: {
        invoiceId,
        payment: { deletedAt: null, status: { in: ['CLEARED', 'PENDING'] } },
      },
      _sum: { amount: true },
    }),
  ]);

  const subtotal = money(sum(lines.map((l) => l.quantity.times(l.unitAmount))));
  const discountTotal = money(sum(lines.map((l) => l.discount)));
  const total = money(subtotal.minus(discountTotal));
  const amountPaid = money(paid._sum.amount ?? ZERO);
  const balance = money(total.minus(amountPaid));

  let status = invoice.status;
  if (status !== InvoiceStatus.VOID && status !== InvoiceStatus.DRAFT) {
    status = balance.lessThanOrEqualTo(ZERO)
      ? InvoiceStatus.PAID
      : amountPaid.greaterThan(ZERO)
        ? InvoiceStatus.PARTIALLY_PAID
        : InvoiceStatus.ISSUED;
  }

  await db.invoice.update({
    where: { id: invoiceId, tenantId },
    data: { subtotal, discountTotal, total, amountPaid, balance, status },
  });
};

/** Rebuild a student's running balance from the ledger. */
export const recomputeAccount = async (
  db: Db,
  tenantId: string,
  studentId: string,
) => {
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
        status: { in: ['CLEARED', 'PENDING'] },
      },
      _sum: { amount: true },
    }),
    db.studentAccount.findUnique({ where: { studentId, tenantId } }),
  ]);

  const openingBalance = existing?.openingBalance ?? ZERO;
  const totalInvoiced = money(invoiced._sum.total ?? ZERO);
  const totalPaid = money(paid._sum.amount ?? ZERO);
  const balance = money(openingBalance.plus(totalInvoiced).minus(totalPaid));

  await db.studentAccount.upsert({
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
};
