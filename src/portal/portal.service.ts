import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AttendanceStatus, InvoiceStatus, Prisma } from '@prisma/client';
import { DashboardsService } from '../dashboards/dashboards.service';
import { ReportCardsService } from '../exams/report-cards.service';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';

const OWED: InvoiceStatus[] = [
  InvoiceStatus.ISSUED,
  InvoiceStatus.PARTIALLY_PAID,
  InvoiceStatus.PAID,
];
const num = (d: Prisma.Decimal | null | undefined) => (d == null ? 0 : Number(d));

/**
 * The parent portal. Every read starts from the caller's own guardian
 * record and its student links: a guardian sees their children and nothing
 * else, whatever ids they send. Report cards appear once the school has sent
 * them to parents.
 */
@Injectable()
export class PortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rbac: RbacService,
    private readonly dashboards: DashboardsService,
    private readonly reportCards: ReportCardsService,
  ) {}

  private async guardianId(tenantId: string, userId: string): Promise<string> {
    const { guardianId } = await this.rbac.getPersonas(userId, tenantId);
    if (!guardianId) {
      throw new ForbiddenException({
        code: 'PERSONA_REQUIRED',
        reason: 'persona',
        message: 'This account is not linked to a guardian',
      });
    }
    return guardianId;
  }

  /** One of the caller's children, or 404 (never confirm someone else's child exists). */
  private async child(tenantId: string, userId: string, studentId: string) {
    const guardianId = await this.guardianId(tenantId, userId);
    const link = await this.prisma.studentGuardian.findFirst({
      where: { guardianId, studentId, student: { tenantId, deletedAt: null } },
      select: { relationship: true },
    });
    if (!link) throw new NotFoundException('Student not found');
    return link;
  }

  async children(tenantId: string, userId: string) {
    const guardianId = await this.guardianId(tenantId, userId);
    const { year, term, today } = await this.dashboards.currentPeriod(tenantId);
    const [guardian, tenant] = await Promise.all([
      this.prisma.guardian.findUnique({
        where: { id: guardianId },
        select: {
          firstName: true,
          lastName: true,
          students: {
            where: { student: { deletedAt: null } },
            select: {
              relationship: true,
              student: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  admissionNumber: true,
                  enrollments: {
                    where: year ? { academicYearId: year.id } : undefined,
                    select: {
                      id: true,
                      status: true,
                      class: { select: { name: true, grade: { select: { name: true } } } },
                    },
                    orderBy: { enrolledOn: 'desc' },
                    take: 1,
                  },
                },
              },
            },
          },
        },
      }),
      this.prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { currency: true, name: true },
      }),
    ]);
    const students = guardian?.students ?? [];
    const studentIds = students.map((s) => s.student.id);
    const enrollmentIds = students.flatMap((s) => s.student.enrollments.map((e) => e.id));

    const [attendance, balances, deliveries] = await Promise.all([
      term
        ? this.prisma.attendanceRecord.groupBy({
            by: ['enrollmentId', 'status'],
            where: {
              tenantId,
              enrollmentId: { in: enrollmentIds },
              date: { gte: term.startDate, lte: today },
            },
            _count: { _all: true },
          })
        : [],
      this.prisma.invoice.groupBy({
        by: ['studentId'],
        where: { tenantId, studentId: { in: studentIds }, deletedAt: null, status: { in: OWED } },
        _sum: { balance: true },
      }),
      this.prisma.reportCardDelivery.findMany({
        where: { tenantId, enrollment: { studentId: { in: studentIds } } },
        select: {
          seriesId: true,
          createdAt: true,
          enrollment: { select: { studentId: true } },
          series: { select: { name: true, deletedAt: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const balanceOf = new Map(balances.map((b) => [b.studentId, num(b._sum.balance)]));
    return {
      school: tenant?.name ?? null,
      currency: tenant?.currency ?? 'KES',
      guardian: guardian ? { firstName: guardian.firstName, lastName: guardian.lastName } : null,
      term: term ? { name: term.name, startDate: term.startDate, endDate: term.endDate } : null,
      children: students.map(({ relationship, student }) => {
        const enrollment = student.enrollments[0] ?? null;
        const counts = { PRESENT: 0, ABSENT: 0, LATE: 0, EXCUSED: 0 } as Record<
          AttendanceStatus,
          number
        >;
        for (const a of attendance) {
          if (a.enrollmentId === enrollment?.id) counts[a.status] += a._count._all;
        }
        const days = Object.values(counts).reduce((s, n) => s + n, 0);
        const seen = new Set<string>();
        const reportCards = deliveries
          .filter((d) => d.enrollment.studentId === student.id && !d.series.deletedAt)
          .filter((d) => (seen.has(d.seriesId) ? false : (seen.add(d.seriesId), true)))
          .map((d) => ({ seriesId: d.seriesId, name: d.series.name, releasedAt: d.createdAt }));
        return {
          studentId: student.id,
          name: `${student.firstName} ${student.lastName}`,
          firstName: student.firstName,
          admissionNumber: student.admissionNumber,
          relationship,
          class: enrollment ? `${enrollment.class.grade.name} ${enrollment.class.name}` : null,
          attendance: {
            days,
            present: counts.PRESENT + counts.LATE,
            absent: counts.ABSENT,
            late: counts.LATE,
            excused: counts.EXCUSED,
            rate: days ? Math.round(((counts.PRESENT + counts.LATE) / days) * 100) : null,
          },
          balance: balanceOf.get(student.id) ?? 0,
          reportCards,
        };
      }),
    };
  }

  /** A child's recent registers and fee account. */
  async childDetail(tenantId: string, userId: string, studentId: string) {
    await this.child(tenantId, userId, studentId);
    const [attendance, invoices, payments, tenant] = await Promise.all([
      this.prisma.attendanceRecord.findMany({
        where: { tenantId, enrollment: { studentId } },
        select: { date: true, status: true, note: true },
        orderBy: { date: 'desc' },
        take: 30,
      }),
      this.prisma.invoice.findMany({
        where: { tenantId, studentId, deletedAt: null, status: { in: OWED } },
        select: {
          id: true,
          invoiceNumber: true,
          issueDate: true,
          dueDate: true,
          total: true,
          amountPaid: true,
          balance: true,
          status: true,
          term: { select: { name: true } },
        },
        orderBy: { issueDate: 'desc' },
        take: 20,
      }),
      this.prisma.payment.findMany({
        where: { tenantId, studentId, deletedAt: null },
        select: { receiptNumber: true, paidOn: true, amount: true, method: true, status: true },
        orderBy: { paidOn: 'desc' },
        take: 20,
      }),
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { currency: true } }),
    ]);
    return {
      currency: tenant?.currency ?? 'KES',
      attendance,
      invoices: invoices.map((i) => ({
        ...i,
        term: i.term?.name ?? null,
        total: num(i.total),
        amountPaid: num(i.amountPaid),
        balance: num(i.balance),
      })),
      payments: payments.map((p) => ({ ...p, amount: num(p.amount) })),
    };
  }

  /** A report card the school has sent to parents, as a PDF. */
  async reportCardPdf(tenantId: string, userId: string, studentId: string, seriesId: string) {
    await this.child(tenantId, userId, studentId);
    const delivery = await this.prisma.reportCardDelivery.findFirst({
      where: { tenantId, seriesId, enrollment: { studentId } },
      select: {
        enrollmentId: true,
        enrollment: { select: { classId: true, class: { select: { gradeId: true } } } },
      },
    });
    if (!delivery) throw new NotFoundException('This report card has not been released yet');
    return this.reportCards.pdf(
      tenantId,
      seriesId,
      { gradeId: delivery.enrollment.class.gradeId, classId: delivery.enrollment.classId },
      [delivery.enrollmentId],
    );
  }
}
