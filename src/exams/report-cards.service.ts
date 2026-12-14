import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { BrandingService } from '../export/branding.service';
import { MailService } from '../mail/mail.service';
import { DbScopes } from '../prisma/db-scope';
import { PrismaService } from '../prisma/prisma.service';
import { TeachingScopeService } from '../rbac/teaching-scope.service';
import {
  CommentBankEntryDto,
  ReportCardSettingsDto,
  ReportCardsQueryDto,
  SaveRemarksDto,
  SendReportCardsDto,
  UpdateCommentBankEntryDto,
} from './dto/report-cards.dto';
import { renderReportCards } from './report-card-pdf';
import {
  Attendance,
  buildReportCards,
  CORE_COMPETENCIES,
  CORE_VALUES,
  fillFromBank,
  Remarks,
  ReportCard,
  suggestedComments,
} from './report-cards';
import { schemeTraits } from './results-analysis';
import { SeriesService } from './series.service';

export interface ReportCardSettings {
  principalName: string | null;
  showFeeBalance: boolean;
  note: string | null;
}

const RATINGS = new Set(['EE', 'ME', 'AE', 'BE']);
const RATED = new Set<string>([...CORE_COMPETENCIES, ...CORE_VALUES]);

const fileSafe = (s: string) => s.replace(/[^\w.-]+/g, '-').replace(/-+/g, '-');

/**
 * Report cards for an exam series: building them, the remarks on them, the
 * comment bank that fills remarks, PDFs, and emailing them to guardians.
 */
@Injectable()
export class ReportCardsService {
  private readonly logger = new Logger(ReportCardsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly series: SeriesService,
    private readonly branding: BrandingService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly scope: TeachingScopeService,
  ) {}

  // ── Settings ────────────────────────────────────────────────────────────

  async settings(tenantId: string): Promise<ReportCardSettings> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { settings: true },
    });
    const raw = ((tenant?.settings as Record<string, unknown> | null)?.reportCards ?? {}) as Partial<
      ReportCardSettings
    >;
    return {
      principalName: typeof raw.principalName === 'string' ? raw.principalName : null,
      showFeeBalance: raw.showFeeBalance === true,
      note: typeof raw.note === 'string' ? raw.note : null,
    };
  }

  async updateSettings(tenantId: string, dto: ReportCardSettingsDto) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { settings: true },
    });
    const all = (tenant?.settings as Record<string, unknown> | null) ?? {};
    const current = await this.settings(tenantId);
    const next: ReportCardSettings = {
      principalName:
        dto.principalName !== undefined ? dto.principalName?.trim() || null : current.principalName,
      showFeeBalance: dto.showFeeBalance ?? current.showFeeBalance,
      note: dto.note !== undefined ? dto.note?.trim() || null : current.note,
    };
    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { settings: { ...all, reportCards: next } as unknown as Prisma.InputJsonValue },
    });
    return next;
  }

  // ── Comment bank ────────────────────────────────────────────────────────

  bank(tenantId: string) {
    return this.prisma.commentBankEntry.findMany({
      where: { tenantId },
      select: { id: true, kind: true, band: true, text: true },
      orderBy: [{ kind: 'asc' }, { band: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async addToBank(tenantId: string, dto: CommentBankEntryDto) {
    return this.prisma.commentBankEntry.create({
      data: { tenantId, kind: dto.kind, band: dto.band?.trim() || null, text: dto.text.trim() },
      select: { id: true, kind: true, band: true, text: true },
    });
  }

  async updateBankEntry(tenantId: string, id: string, dto: UpdateCommentBankEntryDto) {
    await this.bankEntry(tenantId, id);
    return this.prisma.commentBankEntry.update({
      where: { id },
      data: {
        ...(dto.band !== undefined ? { band: dto.band?.trim() || null } : {}),
        ...(dto.text !== undefined ? { text: dto.text.trim() } : {}),
      },
      select: { id: true, kind: true, band: true, text: true },
    });
  }

  async removeBankEntry(tenantId: string, id: string) {
    await this.bankEntry(tenantId, id);
    await this.prisma.commentBankEntry.delete({ where: { id } });
    return { id };
  }

  /** Add the suggested remarks, skipping any the school already has word for word. */
  async addSuggested(tenantId: string) {
    const have = await this.bank(tenantId);
    const key = (e: { kind: string; band: string | null; text: string }) =>
      `${e.kind}|${e.band ?? ''}|${e.text}`;
    const seen = new Set(have.map(key));
    const fresh = suggestedComments().filter((e) => !seen.has(key(e)));
    if (fresh.length) {
      await this.prisma.commentBankEntry.createMany({
        data: fresh.map((e) => ({ tenantId, ...e })),
      });
    }
    return this.bank(tenantId);
  }

  // ── Cards ───────────────────────────────────────────────────────────────

  /** Everything a set of report cards needs, built once. */
  private async build(tenantId: string, seriesId: string, q: ReportCardsQueryDto) {
    // Level-wide, so positions count every stream; filtered to one stream below.
    const { response, series, scheme, teachers, classes } = await this.series.compute(
      tenantId,
      seriesId,
      { gradeId: q.gradeId },
    );
    if (q.classId && !classes.some((c) => c.id === q.classId)) {
      throw new BadRequestException('That class is not at this level');
    }
    const settings = await this.settings(tenantId);
    const enrollmentIds = response.students.map((s) => s.enrollmentId);
    const studentIds = response.students.map((s) => s.studentId);

    const [remarkRows, term, tenant, classTeachers] = await Promise.all([
      this.prisma.reportCardRemark.findMany({
        where: { tenantId, seriesId, enrollmentId: { in: enrollmentIds } },
      }),
      series.term
        ? this.prisma.academicTerm.findUnique({
            where: { id: series.term.id },
            select: { id: true, name: true, order: true, startDate: true, endDate: true, academicYearId: true },
          })
        : null,
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { currency: true } }),
      this.prisma.class.findMany({
        where: { id: { in: classes.map((c) => c.id) } },
        select: { id: true, classTeacher: { select: { title: true, firstName: true, lastName: true } } },
      }),
    ]);

    const remarks = new Map<string, Remarks>(
      remarkRows.map((r) => [
        r.enrollmentId,
        {
          classTeacherComment: r.classTeacherComment,
          principalComment: r.principalComment,
          subjectComments: (r.subjectComments ?? {}) as Record<string, string>,
          competencies: (r.competencies ?? {}) as Record<string, string>,
        },
      ]),
    );

    // Attendance over the series' term.
    let attendance: Map<string, Attendance> | undefined;
    if (term) {
      const rows = await this.prisma.attendanceRecord.groupBy({
        by: ['enrollmentId', 'status'],
        where: {
          tenantId,
          enrollmentId: { in: enrollmentIds },
          date: { gte: term.startDate, lte: term.endDate },
        },
        _count: { _all: true },
      });
      attendance = new Map();
      for (const r of rows) {
        const a = attendance.get(r.enrollmentId) ?? { present: 0, absent: 0, late: 0, excused: 0 };
        const key = r.status.toLowerCase() as keyof Attendance;
        a[key] += r._count._all;
        attendance.set(r.enrollmentId, a);
      }
    }

    // The term after this one: the next in the year, else the first of the next year.
    let opens: Date | null = null;
    if (term) {
      const later = await this.prisma.academicTerm.findFirst({
        where: {
          OR: [
            { academicYearId: term.academicYearId, order: { gt: term.order } },
            { academicYear: { tenantId }, startDate: { gt: term.endDate } },
          ],
        },
        orderBy: { startDate: 'asc' },
        select: { startDate: true },
      });
      opens = later?.startDate ?? null;
    }

    let fees: Map<string, number> | undefined;
    if (settings.showFeeBalance) {
      const accounts = await this.prisma.studentAccount.findMany({
        where: { tenantId, studentId: { in: studentIds } },
        select: { studentId: true, balance: true },
      });
      fees = new Map(accounts.map((a) => [a.studentId, Number(a.balance)]));
    }

    const cards = buildReportCards({
      analysis: response,
      scheme,
      subjects: response.subjects.map((s) => s.subject).sort((a, b) => a.name.localeCompare(b.name)),
      teachers,
      remarks,
      attendance,
      fees,
      classId: q.classId,
    });
    // Cards read best in class order, then by name.
    cards.sort((a, b) => a.className.localeCompare(b.className) || a.name.localeCompare(b.name));

    const traits = schemeTraits(scheme);
    const name = (s: { title: string | null; firstName: string; lastName: string } | null) =>
      s ? [s.title, s.firstName, s.lastName].filter(Boolean).join(' ') : null;
    return {
      series: { id: series.id, name: series.name },
      level: response.level,
      class: q.classId ? (classes.find((c) => c.id === q.classId) ?? null) : null,
      scheme: {
        name: response.schemeName,
        competency: traits.competency,
        ranked: traits.ranked,
        hasPoints: traits.hasPoints,
        bands: [...scheme.bands]
          .sort((a, b) => a.order - b.order)
          .map((b) => ({ label: b.label, remark: b.remark ?? null })),
      },
      comparedWith: response.comparedWith,
      period: term ? `${term.name}, ${series.academicYear.name}` : series.academicYear.name,
      closingDate: term?.endDate ?? null,
      nextTermOpens: opens,
      currency: tenant?.currency ?? 'KES',
      settings,
      classTeachers: new Map(
        classTeachers
          .map((c) => [c.id, name(c.classTeacher)] as const)
          .filter((e): e is readonly [string, string] => e[1] !== null),
      ),
      cards,
    };
  }

  async cards(tenantId: string, seriesId: string, q: ReportCardsQueryDto) {
    const built = await this.build(tenantId, seriesId, q);
    const deliveries = await this.latestDeliveries(
      tenantId,
      seriesId,
      built.cards.map((c) => c.enrollmentId),
    );
    const guardians = await this.guardianEmails(built.cards.map((c) => c.studentId));
    return {
      series: built.series,
      level: built.level,
      class: built.class,
      scheme: built.scheme,
      comparedWith: built.comparedWith,
      period: built.period,
      closingDate: built.closingDate,
      nextTermOpens: built.nextTermOpens,
      currency: built.currency,
      settings: built.settings,
      classTeachers: Object.fromEntries(built.classTeachers),
      competencies: built.scheme.competency
        ? { competencies: CORE_COMPETENCIES, values: CORE_VALUES }
        : null,
      cards: built.cards.map((c) => ({
        ...c,
        delivery: deliveries.get(c.enrollmentId) ?? null,
        guardianEmails: guardians.get(c.studentId)?.length ?? 0,
      })),
    };
  }

  /** `userId` null: the caller has already checked school-wide access (fill from bank). */
  async saveRemarks(
    tenantId: string,
    seriesId: string,
    dto: SaveRemarksDto,
    userId: string | null,
  ) {
    await this.seriesOf(tenantId, seriesId);
    const ids = [...new Set(dto.entries.map((e) => e.enrollmentId))];
    const found = await this.prisma.enrollment.findMany({
      where: { tenantId, id: { in: ids } },
      select: { id: true, classId: true },
    });
    if (found.length !== ids.length) throw new BadRequestException('Student not found');
    const classOf = new Map(found.map((e) => [e.id, e.classId]));
    for (const e of dto.entries) {
      for (const [k, v] of Object.entries(e.subjectComments ?? {})) {
        if (typeof v !== 'string' || v.length > 600) {
          throw new BadRequestException('A subject remark is too long (600 characters at most)');
        }
        if (!/^[0-9a-f-]{36}$/i.test(k)) throw new BadRequestException('Unknown subject');
      }
      for (const [k, v] of Object.entries(e.competencies ?? {})) {
        if (!RATED.has(k)) throw new BadRequestException(`Unknown competency or value: ${k}`);
        if (v !== '' && !RATINGS.has(v)) {
          throw new BadRequestException('Ratings are EE, ME, AE or BE');
        }
      }
    }
    const existing = new Map(
      (
        await this.prisma.reportCardRemark.findMany({
          where: { tenantId, seriesId, enrollmentId: { in: ids } },
        })
      ).map((r) => [r.enrollmentId, r]),
    );
    const clean = (o: Record<string, string>) =>
      Object.fromEntries(Object.entries(o).filter(([, v]) => v.trim() !== ''));

    // Teaching scope: the editor sends a student's whole card, so only the
    // remarks that actually change are checked. Subject remarks belong to the
    // subject's teacher, the class teacher's remark and CBC ratings to the
    // class teacher, the principal's remark to school leadership.
    const reach = userId
      ? await this.scope.reach(tenantId, userId, 'report-cards')
      : ({ all: true } as const);
    if (!reach.all) {
      const same = (a: string | null | undefined, b: string | null | undefined) =>
        (a ?? '').trim() === (b ?? '').trim();
      for (const e of dto.entries) {
        const before = existing.get(e.enrollmentId);
        const classId = classOf.get(e.enrollmentId) as string;
        const oldSubjects = (before?.subjectComments ?? {}) as Record<string, string>;
        const oldRatings = (before?.competencies ?? {}) as Record<string, string>;
        for (const [subjectId, text] of Object.entries(e.subjectComments ?? {})) {
          if (!same(text, oldSubjects[subjectId]) && !this.scope.teachesSubject(reach, classId, subjectId)) {
            throw outsideScope('You can only write remarks for subjects you teach in this class.');
          }
        }
        const classTeacherChange =
          (e.classTeacherComment !== undefined &&
            !same(e.classTeacherComment, before?.classTeacherComment)) ||
          Object.entries(e.competencies ?? {}).some(([k, v]) => !same(v, oldRatings[k]));
        if (classTeacherChange && !this.scope.isClassTeacher(reach, classId)) {
          throw outsideScope("Only this class's class teacher can write the class teacher's remark and ratings.");
        }
        if (e.principalComment !== undefined && !same(e.principalComment, before?.principalComment)) {
          throw outsideScope("Only school leadership can write the principal's remark.");
        }
      }
    }
    await this.prisma.$transaction(
      dto.entries.map((e) => {
        const before = existing.get(e.enrollmentId);
        const subjectComments = clean({
          ...((before?.subjectComments ?? {}) as Record<string, string>),
          ...(e.subjectComments ?? {}),
        });
        const competencies = clean({
          ...((before?.competencies ?? {}) as Record<string, string>),
          ...(e.competencies ?? {}),
        });
        const data = {
          ...(e.classTeacherComment !== undefined
            ? { classTeacherComment: e.classTeacherComment?.trim() || null }
            : {}),
          ...(e.principalComment !== undefined
            ? { principalComment: e.principalComment?.trim() || null }
            : {}),
          subjectComments,
          competencies,
        };
        return this.prisma.reportCardRemark.upsert({
          where: { seriesId_enrollmentId: { seriesId, enrollmentId: e.enrollmentId } },
          create: { tenantId, seriesId, enrollmentId: e.enrollmentId, ...data },
          update: data,
        });
      }),
    );
    return { saved: dto.entries.length };
  }

  /** Fill blank remarks from the comment bank. Remarks already written are kept. */
  async fillRemarks(tenantId: string, seriesId: string, q: ReportCardsQueryDto) {
    const [built, bank] = await Promise.all([
      this.build(tenantId, seriesId, q),
      this.bank(tenantId),
    ]);
    if (bank.length === 0) {
      throw new BadRequestException('The comment bank is empty. Add remarks to it first.');
    }
    const entries = built.cards
      .map((card) => {
        const f = fillFromBank(card, bank, built.scheme.competency);
        const changed =
          Object.keys(f.subjectComments).length > 0 || f.classTeacher || f.principal;
        return changed
          ? {
              enrollmentId: card.enrollmentId,
              subjectComments: f.subjectComments,
              ...(f.classTeacher ? { classTeacherComment: f.classTeacher } : {}),
              ...(f.principal ? { principalComment: f.principal } : {}),
            }
          : null;
      })
      .filter((e): e is NonNullable<typeof e> => e !== null);
    if (entries.length) await this.saveRemarks(tenantId, seriesId, { entries }, null);
    return { filled: entries.length };
  }

  async pdf(tenantId: string, seriesId: string, q: ReportCardsQueryDto, enrollmentIds?: string[]) {
    const built = await this.build(tenantId, seriesId, q);
    const only = enrollmentIds?.length ? new Set(enrollmentIds) : null;
    const cards = only ? built.cards.filter((c) => only.has(c.enrollmentId)) : built.cards;
    const buffer = await this.render(tenantId, built, cards);
    const scope = built.class ? `${built.level.name} ${built.class.name}` : built.level.name;
    const who = cards.length === 1 ? cards[0].name : scope;
    return {
      buffer,
      fileName: `${fileSafe(`${who} ${built.series.name} report card${cards.length === 1 ? '' : 's'}`)}.pdf`,
      contentType: 'application/pdf',
    };
  }

  private async render(tenantId: string, built: Awaited<ReturnType<typeof this.build>>, cards: ReportCard[]) {
    return renderReportCards({
      brand: await this.branding.forTenant(tenantId),
      title: built.series.name,
      period: built.period,
      levelName: built.level.name,
      competency: built.scheme.competency,
      hasPoints: built.scheme.hasPoints,
      comparedWith: built.comparedWith?.name ?? null,
      bands: built.scheme.bands,
      closingDate: built.closingDate,
      nextTermOpens: built.nextTermOpens,
      currency: built.currency,
      principalName: built.settings.principalName,
      classTeachers: built.classTeachers,
      note: built.settings.note,
      cards,
    });
  }

  // ── Sending to guardians ────────────────────────────────────────────────

  /**
   * Queue each card for its guardians' email addresses and send in the
   * background. Students with no guardian email are recorded as such, so the
   * school can see who still needs a printed copy.
   */
  async send(tenantId: string, seriesId: string, dto: SendReportCardsDto, actorId: string) {
    const built = await this.build(tenantId, seriesId, dto);
    const only = dto.enrollmentIds?.length ? new Set(dto.enrollmentIds) : null;
    let cards = only ? built.cards.filter((c) => only.has(c.enrollmentId)) : built.cards;
    if (dto.skipSent) {
      const latest = await this.latestDeliveries(tenantId, seriesId, cards.map((c) => c.enrollmentId));
      cards = cards.filter((c) => latest.get(c.enrollmentId)?.status !== 'SENT');
    }
    if (cards.length === 0) return { queued: 0, noEmail: 0, students: 0 };

    const guardians = await this.guardianEmails(cards.map((c) => c.studentId));
    const rows: Prisma.ReportCardDeliveryCreateManyInput[] = [];
    for (const card of cards) {
      const to = guardians.get(card.studentId) ?? [];
      if (to.length === 0) {
        rows.push({ tenantId, seriesId, enrollmentId: card.enrollmentId, status: 'NO_EMAIL' });
      }
      for (const g of to) {
        rows.push({
          tenantId,
          seriesId,
          enrollmentId: card.enrollmentId,
          email: g.email,
          guardianName: g.name,
          status: 'QUEUED',
        });
      }
    }
    await this.prisma.reportCardDelivery.createMany({ data: rows });
    const queued = rows.filter((r) => r.status === 'QUEUED').length;
    const noEmail = rows.filter((r) => r.status === 'NO_EMAIL').length;

    void this.audit.record({
      action: 'REPORT_CARDS_SENT',
      tenantId,
      actorId,
      resourceType: 'exam_series',
      resourceId: seriesId,
      metadata: { students: cards.length, emails: queued, noEmail },
      summary: `${cards.length} report card(s) for ${built.series.name} queued to ${queued} email address(es)`,
    });

    // Send after replying; each card is rendered once, then mailed to its guardians.
    const schoolName = (await this.branding.forTenant(tenantId)).schoolName;
    setImmediate(() => {
      void DbScopes.forSchool(tenantId, () =>
        this.deliver(tenantId, seriesId, built, cards, schoolName),
      ).catch((error) =>
        this.logger.error(
          `Report card sending stopped: series=${seriesId}`,
          error instanceof Error ? error.stack : String(error),
        ),
      );
    });
    return { queued, noEmail, students: cards.length };
  }

  private async deliver(
    tenantId: string,
    seriesId: string,
    built: Awaited<ReturnType<typeof this.build>>,
    cards: ReportCard[],
    schoolName: string,
  ) {
    for (const card of cards) {
      const pending = await this.prisma.reportCardDelivery.findMany({
        where: { tenantId, seriesId, enrollmentId: card.enrollmentId, status: 'QUEUED' },
      });
      if (pending.length === 0) continue;
      let pdf: Buffer;
      try {
        pdf = await this.render(tenantId, built, [card]);
      } catch (error) {
        await this.prisma.reportCardDelivery.updateMany({
          where: { id: { in: pending.map((p) => p.id) } },
          data: { status: 'FAILED', error: 'The report card could not be made' },
        });
        this.logger.error(`Report card PDF failed: enrollment=${card.enrollmentId}`, String(error));
        continue;
      }
      for (const d of pending) {
        const outcome = await this.mail.sendReportCard({
          to: d.email!,
          guardianName: d.guardianName,
          studentName: card.name,
          schoolName,
          seriesName: built.series.name,
          pdf,
          fileName: `${fileSafe(`${card.name} ${built.series.name}`)}.pdf`,
        });
        await this.prisma.reportCardDelivery.update({
          where: { id: d.id },
          data: outcome.sent
            ? { status: 'SENT', sentAt: new Date(), error: null }
            : { status: 'FAILED', error: (outcome.error ?? 'Not delivered').slice(0, 300) },
        });
      }
    }
  }

  /** Each card's most recent sending: sent if any address got it, else the latest outcome. */
  private async latestDeliveries(tenantId: string, seriesId: string, enrollmentIds: string[]) {
    const rows = await this.prisma.reportCardDelivery.findMany({
      where: { tenantId, seriesId, enrollmentId: { in: enrollmentIds } },
      orderBy: { createdAt: 'desc' },
      select: { enrollmentId: true, status: true, email: true, error: true, createdAt: true, sentAt: true },
    });
    const out = new Map<
      string,
      { status: string; sentTo: string[]; failed: string[]; queued: number; at: Date; error: string | null }
    >();
    // Only the latest round of sending for each student.
    const round = new Map<string, number>();
    for (const r of rows) {
      const first = round.get(r.enrollmentId);
      if (first === undefined) round.set(r.enrollmentId, r.createdAt.getTime());
      else if (first - r.createdAt.getTime() > 5000) continue;
      const d = out.get(r.enrollmentId) ?? {
        status: r.status,
        sentTo: [],
        failed: [],
        queued: 0,
        at: r.createdAt,
        error: null,
      };
      if (r.status === 'SENT' && r.email) d.sentTo.push(r.email);
      if (r.status === 'FAILED' && r.email) {
        d.failed.push(r.email);
        d.error = r.error;
      }
      if (r.status === 'QUEUED') d.queued++;
      d.status = d.queued
        ? 'QUEUED'
        : d.sentTo.length
          ? 'SENT'
          : d.failed.length
            ? 'FAILED'
            : r.status;
      out.set(r.enrollmentId, d);
    }
    return out;
  }

  /** Guardians with an email address, primary first, by student id. */
  private async guardianEmails(studentIds: string[]) {
    const links = await this.prisma.studentGuardian.findMany({
      where: { studentId: { in: studentIds }, guardian: { deletedAt: null, email: { not: null } } },
      select: {
        studentId: true,
        isPrimary: true,
        guardian: { select: { firstName: true, lastName: true, email: true } },
      },
      orderBy: { isPrimary: 'desc' },
    });
    const out = new Map<string, { email: string; name: string }[]>();
    for (const l of links) {
      const email = l.guardian.email!.trim().toLowerCase();
      if (!email) continue;
      const list = out.get(l.studentId) ?? [];
      if (!list.some((g) => g.email === email)) {
        list.push({ email, name: `${l.guardian.firstName} ${l.guardian.lastName}`.trim() });
      }
      out.set(l.studentId, list);
    }
    return out;
  }

  private async seriesOf(tenantId: string, seriesId: string) {
    const s = await this.prisma.examSeries.findFirst({
      where: { id: seriesId, tenantId, deletedAt: null },
      select: { id: true },
    });
    if (!s) throw new NotFoundException('Exam series not found');
  }

  private async bankEntry(tenantId: string, id: string) {
    const e = await this.prisma.commentBankEntry.findFirst({ where: { id, tenantId } });
    if (!e) throw new NotFoundException('Remark not found');
    return e;
  }
}

function outsideScope(message: string): ForbiddenException {
  return new ForbiddenException({ code: 'OUTSIDE_TEACHING_SCOPE', reason: 'scope', message });
}
