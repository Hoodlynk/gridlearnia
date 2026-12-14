import { Injectable } from '@nestjs/common';
import {
  EnrollmentStatus,
  InvoiceStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  TimetableStatus,
} from '@prisma/client';
import { todayIn } from '../common/locale';
import { PrismaService } from '../prisma/prisma.service';

/** Invoices a student actually owes on. */
const OWED: InvoiceStatus[] = [
  InvoiceStatus.ISSUED,
  InvoiceStatus.PARTIALLY_PAID,
  InvoiceStatus.PAID,
];
/** Money that came in (waivers and credit notes settle balances but aren't cash). */
const CASH_METHODS: PaymentMethod[] = [
  PaymentMethod.CASH,
  PaymentMethod.BANK_TRANSFER,
  PaymentMethod.CHEQUE,
  PaymentMethod.MPESA,
  PaymentMethod.CARD,
  PaymentMethod.OTHER,
];
const COUNTED: PaymentStatus[] = [PaymentStatus.CLEARED, PaymentStatus.PENDING];

const num = (d: Prisma.Decimal | number | null | undefined) => (d == null ? 0 : Number(d));
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The staff home pages beyond the leadership overview: what a teacher needs
 * this morning, and what the bursar needs to see about money.
 */
@Injectable()
export class DashboardsService {
  constructor(private readonly prisma: PrismaService) {}

  /** The current academic year and the term today falls in (else the latest started). */
  async currentPeriod(tenantId: string) {
    const [year, tenant] = await Promise.all([
      this.prisma.academicYear.findFirst({
        where: { tenantId, isCurrent: true },
        select: {
          id: true,
          name: true,
          terms: {
            select: { id: true, name: true, startDate: true, endDate: true },
            orderBy: { order: 'asc' },
          },
        },
      }),
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } }),
    ]);
    // The school's own date: at 01:00 in Kampala it is already tomorrow there.
    const today = todayIn(tenant?.timezone ?? 'Africa/Nairobi');
    const term =
      year?.terms.find((t) => t.startDate <= today && t.endDate >= today) ??
      [...(year?.terms ?? [])].reverse().find((t) => t.startDate <= today) ??
      null;
    return { year, term, today };
  }

  // ── Teacher ──────────────────────────────────────────────────────────────

  async teacher(tenantId: string, userId: string) {
    const { year, term, today } = await this.currentPeriod(tenantId);
    const staff = await this.prisma.staff.findFirst({
      where: { tenantId, userId, deletedAt: null },
      select: { id: true, firstName: true },
    });
    const empty = {
      staffLinked: Boolean(staff),
      year: year ? { id: year.id, name: year.name } : null,
      term: term
        ? { id: term.id, name: term.name, startDate: term.startDate, endDate: term.endDate }
        : null,
      lessons: [],
      classes: [],
      registers: [],
      marking: [],
    };
    if (!staff || !year) return empty;

    const [assignments, ownClasses] = await Promise.all([
      this.prisma.teachingAssignment.findMany({
        where: { tenantId, staffId: staff.id, academicYearId: year.id },
        select: {
          classId: true,
          subject: { select: { id: true, name: true } },
          class: { select: { name: true, grade: { select: { name: true, order: true } } } },
        },
      }),
      this.prisma.class.findMany({
        where: { tenantId, classTeacherId: staff.id, academicYearId: year.id, deletedAt: null },
        select: { id: true, name: true, grade: { select: { name: true, order: true } } },
      }),
    ]);

    const classIds = [
      ...new Set([...assignments.map((a) => a.classId), ...ownClasses.map((c) => c.id)]),
    ];
    const enrolled = await this.prisma.enrollment.groupBy({
      by: ['classId'],
      where: { tenantId, classId: { in: classIds }, status: EnrollmentStatus.ENROLLED },
      _count: { _all: true },
    });
    const studentsIn = new Map(enrolled.map((e) => [e.classId, e._count._all]));

    // Registers: the class teacher's streams, marked today or not.
    const marked = await this.prisma.attendanceRecord.groupBy({
      by: ['classId'],
      where: { tenantId, classId: { in: ownClasses.map((c) => c.id) }, date: today },
      _count: { _all: true },
    });
    const markedIn = new Map(marked.map((m) => [m.classId, m._count._all]));

    // Today's lessons from the timetable in force.
    const weekday = ((today.getUTCDay() + 6) % 7) + 1; // ISO: Monday = 1
    const lessons = await this.prisma.timetableEntry.findMany({
      where: {
        tenantId,
        staffId: staff.id,
        day: weekday,
        timetable: {
          status: TimetableStatus.PUBLISHED,
          deletedAt: null,
          effectiveFrom: { lte: today },
          OR: [{ effectiveTo: null }, { effectiveTo: { gte: today } }],
        },
      },
      select: {
        period: { select: { name: true, startTime: true, endTime: true, order: true } },
        subject: { select: { name: true } },
        class: { select: { name: true, grade: { select: { name: true } } } },
        room: { select: { name: true } },
      },
    });

    // Marks still to enter this term: their assessments with fewer scores than students.
    const pairs = assignments.map((a) => ({ classId: a.classId, subjectId: a.subject.id }));
    const assessments = pairs.length
      ? await this.prisma.assessment.findMany({
          where: {
            tenantId,
            deletedAt: null,
            ...(term ? { termId: term.id } : { academicYearId: year.id }),
            OR: pairs,
          },
          select: {
            id: true,
            name: true,
            date: true,
            classId: true,
            subject: { select: { name: true } },
            class: { select: { name: true, grade: { select: { name: true } } } },
            _count: { select: { scores: true } },
          },
          orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
          take: 60,
        })
      : [];

    const label = (c: { name: string; grade: { name: string } }) => `${c.grade.name} ${c.name}`;
    return {
      ...empty,
      lessons: lessons
        .sort((a, b) => a.period.order - b.period.order)
        .map((l) => ({
          period: l.period.name,
          startTime: l.period.startTime,
          endTime: l.period.endTime,
          subject: l.subject.name,
          class: label(l.class),
          room: l.room?.name ?? null,
        })),
      classes: assignments
        .sort(
          (a, b) =>
            a.class.grade.order - b.class.grade.order ||
            label(a.class).localeCompare(label(b.class)),
        )
        .map((a) => ({
          classId: a.classId,
          class: label(a.class),
          subjectId: a.subject.id,
          subject: a.subject.name,
          students: studentsIn.get(a.classId) ?? 0,
        })),
      registers: ownClasses.map((c) => ({
        classId: c.id,
        class: label(c),
        students: studentsIn.get(c.id) ?? 0,
        markedToday: (markedIn.get(c.id) ?? 0) > 0,
      })),
      marking: assessments
        .map((a) => ({
          assessmentId: a.id,
          name: a.name,
          date: a.date,
          class: label(a.class),
          subject: a.subject.name,
          entered: a._count.scores,
          students: studentsIn.get(a.classId) ?? 0,
        }))
        .filter((a) => a.students > 0 && a.entered < a.students)
        .slice(0, 8),
    };
  }

  // ── Finance ──────────────────────────────────────────────────────────────

  async finance(tenantId: string) {
    const { year, term, today } = await this.currentPeriod(tenantId);
    const since = new Date(today.getTime() - 29 * 86_400_000);

    const [tenant, owed, termInvoices, payments, recent, owing] = await Promise.all([
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { currency: true } }),
      this.prisma.invoice.aggregate({
        where: { tenantId, deletedAt: null, status: { in: OWED } },
        _sum: { balance: true },
      }),
      term
        ? this.prisma.invoice.aggregate({
            where: { tenantId, deletedAt: null, status: { in: OWED }, termId: term.id },
            _sum: { total: true, amountPaid: true, balance: true },
            _count: { _all: true },
          })
        : null,
      this.prisma.payment.findMany({
        where: {
          tenantId,
          deletedAt: null,
          status: { in: COUNTED },
          method: { in: CASH_METHODS },
          paidOn: { gte: since },
        },
        select: { paidOn: true, amount: true },
      }),
      this.prisma.payment.findMany({
        where: { tenantId, deletedAt: null, status: { in: COUNTED } },
        select: {
          id: true,
          receiptNumber: true,
          amount: true,
          method: true,
          paidOn: true,
          student: { select: { id: true, firstName: true, lastName: true, admissionNumber: true } },
        },
        orderBy: [{ paidOn: 'desc' }, { createdAt: 'desc' }],
        take: 8,
      }),
      this.prisma.invoice.groupBy({
        by: ['studentId'],
        where: { tenantId, deletedAt: null, status: { in: OWED }, balance: { gt: 0 } },
        _sum: { balance: true },
      }),
    ]);

    // Collections per day over the last 30 days.
    const byDay = new Map<string, number>();
    for (let i = 0; i < 30; i++) byDay.set(isoDay(new Date(since.getTime() + i * 86_400_000)), 0);
    for (const p of payments) {
      const key = isoDay(p.paidOn);
      if (byDay.has(key)) byDay.set(key, (byDay.get(key) ?? 0) + num(p.amount));
    }
    const daily = [...byDay.entries()].map(([day, amount]) => ({ day, amount }));
    const todayKey = isoDay(today);
    const weekAgo = isoDay(new Date(today.getTime() - 6 * 86_400_000));

    // Balances by level, through each owing student's enrolment this year.
    const enrolments = year
      ? await this.prisma.enrollment.findMany({
          where: {
            tenantId,
            academicYearId: year.id,
            studentId: { in: owing.map((o) => o.studentId) },
          },
          select: {
            studentId: true,
            class: { select: { grade: { select: { id: true, name: true, order: true } } } },
          },
        })
      : [];
    const gradeOf = new Map(enrolments.map((e) => [e.studentId, e.class.grade]));
    const levels = new Map<
      string,
      { grade: string; order: number; students: number; balance: number }
    >();
    for (const o of owing) {
      const grade = gradeOf.get(o.studentId);
      const key = grade?.id ?? 'none';
      const row = levels.get(key) ?? {
        grade: grade?.name ?? 'Not enrolled this year',
        order: grade?.order ?? 999,
        students: 0,
        balance: 0,
      };
      row.students += 1;
      row.balance += num(o._sum.balance);
      levels.set(key, row);
    }

    return {
      currency: tenant?.currency ?? 'KES',
      term: term ? { id: term.id, name: term.name } : null,
      collectedToday: daily.find((d) => d.day === todayKey)?.amount ?? 0,
      collectedThisWeek: daily.filter((d) => d.day >= weekAgo).reduce((s, d) => s + d.amount, 0),
      outstanding: num(owed._sum.balance),
      studentsOwing: owing.length,
      thisTerm: termInvoices
        ? {
            billed: num(termInvoices._sum.total),
            collected: num(termInvoices._sum.amountPaid),
            balance: num(termInvoices._sum.balance),
            invoices: termInvoices._count._all,
          }
        : null,
      daily,
      byLevel: [...levels.values()]
        .sort((a, b) => a.order - b.order)
        .map(({ grade, students, balance }) => ({ grade, students, balance })),
      recent: recent.map((p) => ({
        id: p.id,
        receiptNumber: p.receiptNumber,
        amount: num(p.amount),
        method: p.method,
        paidOn: p.paidOn,
        student: {
          id: p.student.id,
          name: `${p.student.firstName} ${p.student.lastName}`,
          admissionNumber: p.student.admissionNumber,
        },
      })),
    };
  }
}
