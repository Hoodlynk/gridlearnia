import {
  ImportEntity,
  ImportMode,
  InvoiceStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
} from '@prisma/client';
import { money, ZERO } from '../../finance/money';
import { FieldReader } from './fields';
import { STUDENT_REF_ALIASES, resolveStudentId } from './student-ref';
import { recomputeAccount, recomputeInvoiceTotals } from './invoices.importer';
import {
  CommitResult,
  Db,
  EntityImporter,
  ImportContext,
  ValidationResult,
} from './types';

const METHOD_LOOKUP: Record<string, PaymentMethod> = {
  cash: PaymentMethod.CASH,
  bank: PaymentMethod.BANK_TRANSFER,
  banktransfer: PaymentMethod.BANK_TRANSFER,
  transfer: PaymentMethod.BANK_TRANSFER,
  eft: PaymentMethod.BANK_TRANSFER,
  deposit: PaymentMethod.BANK_TRANSFER,
  cheque: PaymentMethod.CHEQUE,
  check: PaymentMethod.CHEQUE,
  mpesa: PaymentMethod.MPESA,
  mobilemoney: PaymentMethod.MPESA,
  card: PaymentMethod.CARD,
  visa: PaymentMethod.CARD,
  waiver: PaymentMethod.WAIVER,
  bursary: PaymentMethod.WAIVER,
  scholarship: PaymentMethod.WAIVER,
  creditnote: PaymentMethod.CREDIT_NOTE,
  other: PaymentMethod.OTHER,
};

const STATUS_LOOKUP: Record<string, PaymentStatus> = {
  cleared: PaymentStatus.CLEARED,
  paid: PaymentStatus.CLEARED,
  confirmed: PaymentStatus.CLEARED,
  complete: PaymentStatus.CLEARED,
  pending: PaymentStatus.PENDING,
  uncleared: PaymentStatus.PENDING,
  bounced: PaymentStatus.BOUNCED,
  returned: PaymentStatus.BOUNCED,
  reversed: PaymentStatus.REVERSED,
  cancelled: PaymentStatus.REVERSED,
};

/**
 * Historical receipts.
 *
 * A row naming an invoiceNumber is allocated to that invoice; a row without one
 * settles the student's oldest unpaid invoices first, which is the convention a
 * bursar expects. Money that outruns the bills stays unallocated and shows as
 * the student's credit rather than being silently dropped.
 */
export const paymentsImporter: EntityImporter = {
  entity: ImportEntity.PAYMENTS,
  label: 'Payments',
  description:
    'Receipts and fee payments. Allocates to a named invoice, or oldest-first when none is given.',
  columns: [
    { name: 'admissionNumber', aliases: STUDENT_REF_ALIASES.admissionNumber, required: true, description: 'Or use studentExternalId', example: 'ADM-2026-001' },
    { name: 'studentExternalId', aliases: STUDENT_REF_ALIASES.externalId, description: 'The id in your old system', example: '48213' },
    { name: 'receiptNumber', aliases: ['receipt no', 'receiptNo', 'receipt'], required: true, description: 'Unique within the school', example: 'RCP-2026-0871' },
    { name: 'externalId', aliases: ['payment_external_id', 'paymentExternalId', 'old payment id'], description: 'The payment id in your old system', example: 'PAY-77120' },
    { name: 'amount', aliases: ['paid', 'credit', 'amount paid'], required: true, description: 'The amount received', example: '20000' },
    { name: 'paidOn', aliases: ['payment date', 'date', 'paid on', 'receipt date'], required: true, description: 'YYYY-MM-DD or DD/MM/YYYY', example: '2026-01-15' },
    { name: 'method', aliases: ['payment method', 'mode', 'channel'], description: 'cash, bank, cheque, mpesa, card, waiver, other', example: 'mpesa' },
    { name: 'status', description: 'cleared, pending, bounced, reversed — defaults to cleared', example: 'cleared' },
    { name: 'reference', aliases: ['transaction ref', 'mpesa code', 'cheque no'], description: '', example: 'QGR7X8H2LM' },
    { name: 'invoiceNumber', aliases: ['invoice no', 'invoiceNo', 'against invoice'], description: 'Allocate to this invoice; omit to settle oldest-first', example: 'INV-2026-0412' },
    { name: 'bankName', aliases: ['bank'], description: '', example: 'Equity Bank' },
    { name: 'payerName', aliases: ['payer', 'paid by'], description: '', example: 'Grace Otieno' },
    { name: 'notes', description: '', example: 'Carried over from Zeraki' },
  ],

  async validate(
    db: Db,
    ctx: ImportContext,
    raw: Record<string, string>,
  ): Promise<ValidationResult> {
    const f = new FieldReader(raw);

    const studentId = await resolveStudentId(db, ctx, f);
    const receiptNumber = f.required('receiptNumber', ['receiptNumber', 'receipt no', 'receiptNo', 'receipt']);
    const externalId = f.optional(['paymentExternalId', 'payment_external_id', 'externalId', 'old payment id']);
    const amount = f.money('amount', ['amount', 'paid', 'credit', 'amount paid'], { required: true });
    const paidOn = f.date('paidOn', ['paidOn', 'payment date', 'date', 'paid on', 'receipt date'], { required: true });
    const method = f.enum('method', ['method', 'payment method', 'mode', 'channel'], METHOD_LOOKUP, {
      fallback: PaymentMethod.CASH,
    });
    const status = f.enum('status', ['status'], STATUS_LOOKUP, {
      fallback: PaymentStatus.CLEARED,
    });
    const reference = f.optional(['reference', 'transaction ref', 'mpesa code', 'cheque no']);
    const invoiceNumber = f.optional(['invoiceNumber', 'invoice no', 'invoiceNo', 'against invoice']);
    const bankName = f.optional(['bankName', 'bank']);
    const payerName = f.optional(['payerName', 'payer', 'paid by']);
    const notes = f.optional(['notes', 'remark']);

    if (amount && amount.lessThanOrEqualTo(ZERO)) {
      f.fail('amount', 'amount must be greater than zero');
    }
    if (!f.ok) return { errors: f.errors };

    let invoiceId: string | null = null;
    if (invoiceNumber) {
      const invoice = await db.invoice.findFirst({
        where: { tenantId: ctx.tenantId, invoiceNumber, deletedAt: null },
        select: { id: true, studentId: true, status: true },
      });
      if (!invoice) {
        f.fail(
          'invoiceNumber',
          `no invoice ${invoiceNumber} exists — import the invoices file first`,
        );
      } else if (invoice.studentId !== studentId) {
        f.fail(
          'invoiceNumber',
          `invoice ${invoiceNumber} belongs to a different student`,
        );
      } else if (invoice.status === InvoiceStatus.VOID) {
        f.fail('invoiceNumber', `invoice ${invoiceNumber} is void`);
      } else {
        invoiceId = invoice.id;
      }
    }
    if (!f.ok) return { errors: f.errors };

    const existing = await db.payment.findFirst({
      where: {
        tenantId: ctx.tenantId,
        deletedAt: null,
        OR: [
          ...(externalId ? [{ externalId }] : []),
          { receiptNumber: receiptNumber! },
        ],
      },
      select: { id: true },
    });

    return {
      errors: [],
      matchedId: existing?.id,
      normalized: {
        studentId,
        receiptNumber,
        externalId: externalId ?? null,
        amount: amount!.toString(),
        paidOn,
        method,
        status,
        reference: reference ?? null,
        invoiceId,
        bankName: bankName ?? null,
        payerName: payerName ?? null,
        notes: notes ?? null,
      },
    };
  },

  async commit(
    db: Db,
    ctx: ImportContext,
    n: Record<string, unknown>,
    matchedId?: string,
  ): Promise<CommitResult> {
    if (matchedId && ctx.mode === ImportMode.CREATE_ONLY) {
      return { targetId: matchedId, skipped: true };
    }

    const studentId = n.studentId as string;
    const amount = new Prisma.Decimal(n.amount as string);
    const status = n.status as PaymentStatus;

    const data = {
      amount,
      paidOn: n.paidOn as Date,
      method: n.method as PaymentMethod,
      status,
      reference: (n.reference as string | null) ?? null,
      bankName: (n.bankName as string | null) ?? null,
      payerName: (n.payerName as string | null) ?? null,
      notes: (n.notes as string | null) ?? null,
    };

    let paymentId: string;
    if (matchedId) {
      // Re-importing a receipt replaces its split rather than stacking a
      // second allocation on top of the first.
      await db.paymentAllocation.deleteMany({ where: { paymentId: matchedId } });
      await db.payment.update({
        where: { id: matchedId, tenantId: ctx.tenantId },
        data: { ...data, allocatedAmount: ZERO },
      });
      paymentId = matchedId;
    } else {
      const created = await db.payment.create({
        data: {
          ...data,
          tenantId: ctx.tenantId,
          studentId,
          receiptNumber: n.receiptNumber as string,
          externalId: (n.externalId as string | null) ?? null,
          sourceSystem: ctx.sourceSystem ?? null,
          allocatedAmount: ZERO,
        },
        select: { id: true },
      });
      paymentId = created.id;
    }

    // Dead money settles nothing — record it and leave the invoices owed.
    const live =
      status === PaymentStatus.CLEARED || status === PaymentStatus.PENDING;

    if (live) {
      const targets = await resolveTargets(
        db,
        ctx.tenantId,
        studentId,
        n.invoiceId as string | null,
      );

      let left = amount;
      const touched: string[] = [];
      for (const invoice of targets) {
        if (left.lessThanOrEqualTo(ZERO)) break;
        const take = money(Prisma.Decimal.min(left, invoice.balance));
        if (take.lessThanOrEqualTo(ZERO)) continue;
        await db.paymentAllocation.create({
          data: {
            tenantId: ctx.tenantId,
            paymentId,
            invoiceId: invoice.id,
            amount: take,
          },
        });
        touched.push(invoice.id);
        left = left.minus(take);
      }

      for (const invoiceId of touched) {
        await recomputeInvoiceTotals(db, ctx.tenantId, invoiceId);
      }
      await db.payment.update({
        where: { id: paymentId, tenantId: ctx.tenantId },
        data: { allocatedAmount: money(amount.minus(left)) },
      });
    }

    await recomputeAccount(db, ctx.tenantId, studentId);
    return { targetId: paymentId };
  },
};

/** The invoices this payment should settle, in the order it should settle them. */
const resolveTargets = async (
  db: Db,
  tenantId: string,
  studentId: string,
  invoiceId: string | null,
) => {
  if (invoiceId) {
    const invoice = await db.invoice.findUnique({
      where: { id: invoiceId, tenantId },
      select: { id: true, balance: true },
    });
    return invoice ? [invoice] : [];
  }
  return db.invoice.findMany({
    where: {
      tenantId,
      studentId,
      deletedAt: null,
      status: { in: [InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID] },
      balance: { gt: 0 },
    },
    select: { id: true, balance: true },
    orderBy: [{ issueDate: 'asc' }, { createdAt: 'asc' }],
  });
};
