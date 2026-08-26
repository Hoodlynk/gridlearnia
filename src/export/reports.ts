import { ReportColumn } from './report.types';

/**
 * Column definitions for the reports each domain exports.
 *
 * They live together so the printed shape of a roster or a fee statement is
 * one edit, and so CSV and PDF can never drift apart — both formats read the
 * same list.
 */

const fullName = (person: {
  firstName: string;
  middleName?: string | null;
  lastName: string;
}): string =>
  [person.firstName, person.middleName, person.lastName]
    .filter(Boolean)
    .join(' ');

const date = (value: Date | null | undefined): string =>
  value ? new Date(value).toISOString().slice(0, 10) : '';

/** Decimal columns arrive as Prisma Decimal; render at two places, right-aligned. */
const amount = (value: { toFixed(places: number): string } | null | undefined): string =>
  value ? value.toFixed(2) : '0.00';

export interface StudentReportRow {
  admissionNumber: string;
  firstName: string;
  middleName: string | null;
  lastName: string;
  gender: string | null;
  status: string;
  campus: { name: string };
}

export const STUDENT_COLUMNS: ReportColumn<StudentReportRow>[] = [
  { header: 'Adm No', value: (r) => r.admissionNumber, width: 1.2 },
  { header: 'Name', value: fullName, width: 2.6 },
  { header: 'Gender', value: (r) => r.gender ?? '', width: 0.8 },
  { header: 'Status', value: (r) => r.status, width: 1 },
  { header: 'Campus', value: (r) => r.campus.name, width: 1.4 },
];

export interface StaffReportRow {
  staffNumber: string;
  title: string | null;
  firstName: string;
  middleName: string | null;
  lastName: string;
  email: string | null;
  phone: string | null;
  employmentType: string;
  status: string;
  department?: { name: string } | null;
}

export const STAFF_COLUMNS: ReportColumn<StaffReportRow>[] = [
  { header: 'Staff No', value: (r) => r.staffNumber, width: 1.1 },
  {
    header: 'Name',
    value: (r) => [r.title, fullName(r)].filter(Boolean).join(' '),
    width: 2.2,
  },
  { header: 'Department', value: (r) => r.department?.name ?? '', width: 1.4 },
  { header: 'Employment', value: (r) => r.employmentType.replace(/_/g, ' '), width: 1.1 },
  { header: 'Status', value: (r) => r.status, width: 0.9 },
  { header: 'Email', value: (r) => r.email ?? '', width: 2 },
  { header: 'Phone', value: (r) => r.phone ?? '', width: 1.2 },
];

export interface BalanceReportRow {
  openingBalance: { toFixed(p: number): string };
  totalInvoiced: { toFixed(p: number): string };
  totalPaid: { toFixed(p: number): string };
  balance: { toFixed(p: number): string };
  student: {
    admissionNumber: string;
    firstName: string;
    lastName: string;
    campus: { name: string };
  };
}

export const BALANCE_COLUMNS: ReportColumn<BalanceReportRow>[] = [
  { header: 'Adm No', value: (r) => r.student.admissionNumber, width: 1.2 },
  {
    header: 'Student',
    value: (r) => `${r.student.firstName} ${r.student.lastName}`,
    width: 2.4,
  },
  { header: 'Campus', value: (r) => r.student.campus.name, width: 1.3 },
  { header: 'Opening', value: (r) => amount(r.openingBalance), width: 1.1, align: 'right' },
  { header: 'Invoiced', value: (r) => amount(r.totalInvoiced), width: 1.1, align: 'right' },
  { header: 'Paid', value: (r) => amount(r.totalPaid), width: 1.1, align: 'right' },
  { header: 'Balance', value: (r) => amount(r.balance), width: 1.1, align: 'right' },
];

export interface InvoiceReportRow {
  invoiceNumber: string;
  status: string;
  issueDate: Date;
  dueDate: Date | null;
  total: { toFixed(p: number): string };
  amountPaid: { toFixed(p: number): string };
  balance: { toFixed(p: number): string };
  student: { admissionNumber: string; firstName: string; lastName: string };
  term?: { name: string } | null;
}

export const INVOICE_COLUMNS: ReportColumn<InvoiceReportRow>[] = [
  { header: 'Invoice', value: (r) => r.invoiceNumber, width: 1.3 },
  { header: 'Adm No', value: (r) => r.student.admissionNumber, width: 1.1 },
  {
    header: 'Student',
    value: (r) => `${r.student.firstName} ${r.student.lastName}`,
    width: 2.2,
  },
  { header: 'Term', value: (r) => r.term?.name ?? '', width: 1 },
  { header: 'Issued', value: (r) => date(r.issueDate), width: 1 },
  { header: 'Due', value: (r) => date(r.dueDate), width: 1 },
  { header: 'Status', value: (r) => r.status.replace(/_/g, ' '), width: 1.1 },
  { header: 'Total', value: (r) => amount(r.total), width: 1.1, align: 'right' },
  { header: 'Paid', value: (r) => amount(r.amountPaid), width: 1.1, align: 'right' },
  { header: 'Balance', value: (r) => amount(r.balance), width: 1.1, align: 'right' },
];
