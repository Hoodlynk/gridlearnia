import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, TestAttempt } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateOnlineTestDto,
  MarkAttemptDto,
  SaveAnswersDto,
  UpdateOnlineTestDto,
} from './dto/online-tests.dto';
import { ExamImagesService } from './exam-images.service';
import {
  AUTO_MARKED,
  AnswerValue,
  Answers,
  LayoutEntry,
  PaperQuestion,
  autoMark,
  buildLayout,
  cleanAnswer,
  correctAnswer,
  studentContent,
} from './online-marking';
import { imageIdsOf, QuestionContent } from './question-content';

/** Answers saved this long after the deadline still count (slow networks). */
const GRACE_MS = 60_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

type AttemptState = 'not-started' | 'in-progress' | 'submitted' | 'marked';

/**
 * Online tests: a paper from the question bank sat on screen by one or more
 * classes within a window. Each class gets an assessment (so marks flow into
 * results analysis and report cards like any other), each student one
 * attempt with their own order of questions. Objective questions are marked
 * on submit; written answers wait for a teacher.
 */
@Injectable()
export class OnlineTestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly images: ExamImagesService,
  ) {}

  // ── Staff ──────────────────────────────────────────────────────────────

  async list(tenantId: string) {
    const tests = await this.prisma.onlineTest.findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { opensAt: 'desc' },
      take: 200,
      select: {
        ...testSelect,
        assessments: { where: { deletedAt: null }, select: assessmentSelect },
        _count: { select: { attempts: true } },
        attempts: { where: { submittedAt: { not: null } }, select: { id: true } },
      },
    });
    const now = new Date();
    return tests.map(({ attempts, _count, assessments, ...t }) => ({
      ...t,
      status: windowState(t, now),
      classes: assessments.map(classOf),
      started: _count.attempts,
      submitted: attempts.length,
    }));
  }

  /** Classes a test is set for, for the teaching-scope check. */
  async classIdsOf(tenantId: string, id: string) {
    const test = await this.test(tenantId, id);
    const assessments = await this.prisma.assessment.findMany({
      where: { onlineTestId: id, tenantId, deletedAt: null },
      select: { classId: true },
    });
    return { paperId: test.examPaperId, classIds: assessments.map((a) => a.classId) };
  }

  async create(tenantId: string, userId: string, dto: CreateOnlineTestDto) {
    const paper = await this.prisma.examPaper.findFirst({
      where: { id: dto.examPaperId, tenantId, deletedAt: null },
      select: { id: true, title: true, subjectId: true, status: true },
    });
    if (!paper) throw new NotFoundException('Paper not found');
    const questions = await this.questions(paper.id);
    if (questions.length === 0) throw new BadRequestException('Add questions to the paper first');
    const total = round2(questions.reduce((t, q) => t + q.marks, 0));

    const window = checkWindow(new Date(dto.opensAt), new Date(dto.closesAt), dto.durationMinutes);

    const classes = await this.prisma.class.findMany({
      where: { id: { in: dto.classIds }, tenantId, deletedAt: null },
      select: { id: true, academicYearId: true },
    });
    if (classes.length !== new Set(dto.classIds).size) {
      throw new BadRequestException('Class not found for this school');
    }
    let termId = dto.termId ?? null;
    if (dto.termId) {
      const years = new Set(classes.map((c) => c.academicYearId));
      const term = await this.prisma.academicTerm.findFirst({
        where: { id: dto.termId, academicYearId: { in: [...years] } },
        select: { id: true },
      });
      if (!term || years.size > 1) {
        throw new BadRequestException('The term must belong to the academic year of every class');
      }
    }
    if (dto.seriesId) {
      const series = await this.prisma.examSeries.findFirst({
        where: { id: dto.seriesId, tenantId, deletedAt: null },
        select: { academicYearId: true, termId: true },
      });
      if (!series || classes.some((c) => c.academicYearId !== series.academicYearId)) {
        throw new BadRequestException("Every class must be in the exam series' academic year");
      }
      termId ??= series.termId;
    }

    const title = (dto.title?.trim() || paper.title).slice(0, 100);
    const test = await this.prisma.$transaction(async (tx) => {
      const created = await tx.onlineTest.create({
        data: {
          tenantId,
          examPaperId: paper.id,
          title,
          opensAt: window.opensAt,
          closesAt: window.closesAt,
          durationMinutes: dto.durationMinutes,
          shuffleQuestions: dto.shuffleQuestions ?? true,
          shuffleOptions: dto.shuffleOptions ?? true,
          release: dto.release ?? 'AFTER_CLOSE',
          createdById: userId,
        },
      });
      await tx.assessment.createMany({
        data: classes.map((c) => ({
          tenantId,
          classId: c.id,
          subjectId: paper.subjectId,
          academicYearId: c.academicYearId,
          termId,
          seriesId: dto.seriesId ?? null,
          examPaperId: paper.id,
          onlineTestId: created.id,
          name: title,
          maxScore: total,
          date: window.opensAt,
        })),
      });
      if (paper.status === 'DRAFT') {
        await tx.examPaper.update({ where: { id: paper.id }, data: { status: 'READY' } });
      }
      return created;
    });
    return this.get(tenantId, test.id);
  }

  async update(tenantId: string, id: string, dto: UpdateOnlineTestDto) {
    const test = await this.test(tenantId, id);
    const started = await this.prisma.testAttempt.count({ where: { onlineTestId: id } });
    const opensAt = dto.opensAt ? new Date(dto.opensAt) : test.opensAt;
    const closesAt = dto.closesAt ? new Date(dto.closesAt) : test.closesAt;
    const duration = dto.durationMinutes ?? test.durationMinutes;
    if (dto.opensAt || dto.closesAt || dto.durationMinutes)
      checkWindow(opensAt, closesAt, duration, !!started);
    if (started > 0 && (dto.shuffleQuestions !== undefined || dto.shuffleOptions !== undefined)) {
      throw new ConflictException(
        'Students have started: the order of questions can no longer change',
      );
    }
    if (started > 0 && dto.opensAt && opensAt.getTime() !== test.opensAt.getTime()) {
      throw new ConflictException('Students have started: the opening time can no longer change');
    }
    const title = dto.title?.trim();
    await this.prisma.$transaction([
      this.prisma.onlineTest.update({
        where: { id },
        data: {
          ...(title ? { title } : {}),
          opensAt,
          closesAt,
          durationMinutes: duration,
          ...(dto.shuffleQuestions !== undefined ? { shuffleQuestions: dto.shuffleQuestions } : {}),
          ...(dto.shuffleOptions !== undefined ? { shuffleOptions: dto.shuffleOptions } : {}),
          ...(dto.release ? { release: dto.release } : {}),
        },
      }),
      ...(title
        ? [
            this.prisma.assessment.updateMany({
              where: { onlineTestId: id, tenantId },
              data: { name: title },
            }),
          ]
        : []),
    ]);
    return this.get(tenantId, id);
  }

  /** Removes the test; its assessments and any marks stay. */
  async remove(tenantId: string, id: string) {
    await this.test(tenantId, id);
    await this.prisma.onlineTest.update({ where: { id }, data: { deletedAt: new Date() } });
    return { deleted: true };
  }

  async release(tenantId: string, id: string) {
    await this.test(tenantId, id);
    await this.finaliseExpired(tenantId, id);
    await this.prisma.onlineTest.update({ where: { id }, data: { releasedAt: new Date() } });
    return this.get(tenantId, id);
  }

  async withhold(tenantId: string, id: string) {
    await this.test(tenantId, id);
    await this.prisma.onlineTest.update({ where: { id }, data: { releasedAt: null } });
    return this.get(tenantId, id);
  }

  /** The test with every student in its classes and how far each got. */
  async get(tenantId: string, id: string) {
    await this.finaliseExpired(tenantId, id);
    const test = await this.prisma.onlineTest.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: {
        ...testSelect,
        assessments: { where: { deletedAt: null }, select: assessmentSelect },
      },
    });
    if (!test) throw new NotFoundException('Online test not found');
    const questions = await this.questions(test.examPaperId);
    const manual = questions.filter((q) => !AUTO_MARKED.has(q.type)).map((q) => q.questionId);

    const assessmentIds = test.assessments.map((a) => a.id);
    const [enrollments, attempts, scores, manualMarks] = await Promise.all([
      this.prisma.enrollment.findMany({
        where: {
          tenantId,
          classId: { in: test.assessments.map((a) => a.class.id) },
          status: 'ENROLLED',
        },
        select: {
          id: true,
          classId: true,
          student: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              admissionNumber: true,
              userId: true,
            },
          },
        },
        orderBy: [{ student: { firstName: 'asc' } }, { student: { lastName: 'asc' } }],
      }),
      this.prisma.testAttempt.findMany({
        where: { onlineTestId: id },
        select: {
          id: true,
          enrollmentId: true,
          startedAt: true,
          deadlineAt: true,
          submittedAt: true,
          focusLosses: true,
        },
      }),
      this.prisma.assessmentScore.findMany({
        where: { assessmentId: { in: assessmentIds } },
        select: { enrollmentId: true, score: true },
      }),
      manual.length
        ? this.prisma.questionScore.groupBy({
            by: ['enrollmentId'],
            where: { assessmentId: { in: assessmentIds }, questionId: { in: manual } },
            _count: { _all: true },
          })
        : Promise.resolve([] as { enrollmentId: string; _count: { _all: number } }[]),
    ]);
    const attemptOf = new Map(attempts.map((a) => [a.enrollmentId, a]));
    const scoreOf = new Map(scores.map((s) => [s.enrollmentId, Number(s.score)]));
    const markedOf = new Map(manualMarks.map((m) => [m.enrollmentId, m._count._all]));
    const classNames = new Map(test.assessments.map((a) => [a.class.id, classOf(a).name]));

    const students = enrollments.map((e) => {
      const a = attemptOf.get(e.id);
      const state: AttemptState = !a
        ? 'not-started'
        : !a.submittedAt
          ? 'in-progress'
          : (markedOf.get(e.id) ?? 0) >= manual.length
            ? 'marked'
            : 'submitted';
      return {
        enrollmentId: e.id,
        studentId: e.student.id,
        name: `${e.student.firstName} ${e.student.lastName}`,
        admissionNumber: e.student.admissionNumber,
        hasLogin: !!e.student.userId,
        class: classNames.get(e.classId) ?? '',
        state,
        attemptId: a?.id ?? null,
        startedAt: a?.startedAt ?? null,
        deadlineAt: a?.deadlineAt ?? null,
        submittedAt: a?.submittedAt ?? null,
        focusLosses: a?.focusLosses ?? 0,
        score: a?.submittedAt ? (scoreOf.get(e.id) ?? null) : null,
      };
    });

    const { assessments, ...rest } = test;
    return {
      ...rest,
      status: windowState(test, new Date()),
      outOf: round2(questions.reduce((t, q) => t + q.marks, 0)),
      questions: questions.length,
      toMarkByTeacher: manual.length,
      classes: assessments.map(classOf),
      students,
      summary: {
        students: students.length,
        notStarted: students.filter((s) => s.state === 'not-started').length,
        inProgress: students.filter((s) => s.state === 'in-progress').length,
        submitted: students.filter((s) => s.state === 'submitted').length,
        marked: students.filter((s) => s.state === 'marked').length,
        withoutLogin: students.filter((s) => !s.hasLogin).length,
      },
    };
  }

  /** One student's answers, question by question, for marking. */
  async attemptForMarking(tenantId: string, id: string, attemptId: string) {
    const test = await this.test(tenantId, id);
    const attempt = await this.attempt(tenantId, id, attemptId);
    const questions = await this.questions(test.examPaperId);
    const byId = new Map(questions.map((q) => [q.questionId, q]));
    const marks = await this.prisma.questionScore.findMany({
      where: { assessmentId: attempt.assessmentId, enrollmentId: attempt.enrollmentId },
      select: { questionId: true, score: true },
    });
    const markOf = new Map(marks.map((m) => [m.questionId, Number(m.score)]));
    const answers = answersOf(attempt.answers);
    const student = await this.prisma.enrollment.findUnique({
      where: { id: attempt.enrollmentId },
      select: { student: { select: { firstName: true, lastName: true, admissionNumber: true } } },
    });
    const layout = layoutOf(attempt.layout).filter((e) => byId.has(e.questionId));
    const imageUrls = await this.imageUrls(tenantId, questions);
    return {
      attemptId: attempt.id,
      student: student
        ? {
            name: `${student.student.firstName} ${student.student.lastName}`,
            admissionNumber: student.student.admissionNumber,
          }
        : null,
      startedAt: attempt.startedAt,
      submittedAt: attempt.submittedAt,
      deadlineAt: attempt.deadlineAt,
      focusLosses: attempt.focusLosses,
      imageUrls,
      // In the paper's own order, so marking follows the marking scheme.
      questions: questions.map((q, i) => ({
        number: i + 1,
        questionId: q.questionId,
        type: q.type,
        marks: q.marks,
        content: q.content,
        autoMarked: AUTO_MARKED.has(q.type),
        answer: answers[q.questionId] ?? null,
        mark: markOf.get(q.questionId) ?? null,
        seen: layout.some((e) => e.questionId === q.questionId),
      })),
      total: round2([...markOf.values()].reduce((a, b) => a + b, 0)),
    };
  }

  async markAttempt(tenantId: string, id: string, attemptId: string, dto: MarkAttemptDto) {
    const test = await this.test(tenantId, id);
    const attempt = await this.attempt(tenantId, id, attemptId);
    if (!attempt.submittedAt) {
      throw new ConflictException('The student is still sitting the test');
    }
    const questions = await this.questions(test.examPaperId);
    const byId = new Map(questions.map((q) => [q.questionId, q]));
    const writes: Prisma.PrismaPromise<unknown>[] = [];
    for (const [questionId, value] of Object.entries(dto.marks)) {
      const q = byId.get(questionId);
      if (!q) throw new BadRequestException('A question is not on this paper');
      if (value === null) {
        writes.push(
          this.prisma.questionScore.deleteMany({
            where: {
              assessmentId: attempt.assessmentId,
              enrollmentId: attempt.enrollmentId,
              questionId,
            },
          }),
        );
        continue;
      }
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > q.marks) {
        throw new BadRequestException(`Marks for a question must be between 0 and ${q.marks}`);
      }
      writes.push(this.upsertMark(tenantId, attempt, questionId, round2(value)));
    }
    await this.prisma.$transaction(writes);
    await this.storeTotal(tenantId, attempt);
    return this.attemptForMarking(tenantId, id, attemptId);
  }

  /** More time for one student (a power cut, a crash): reopens a submitted attempt too. */
  async extendAttempt(tenantId: string, id: string, attemptId: string, minutes: number) {
    await this.test(tenantId, id);
    await this.attempt(tenantId, id, attemptId);
    await this.prisma.testAttempt.update({
      where: { id: attemptId },
      data: { deadlineAt: new Date(Date.now() + minutes * 60_000), submittedAt: null },
    });
    return this.get(tenantId, id);
  }

  // ── Students ───────────────────────────────────────────────────────────

  /** Tests set for the student's classes: what is coming, open, and done. */
  async myTests(tenantId: string, studentId: string) {
    const enrollments = await this.enrollmentsOf(tenantId, studentId);
    if (enrollments.length === 0) return [];
    const assessments = await this.prisma.assessment.findMany({
      where: {
        tenantId,
        deletedAt: null,
        classId: { in: enrollments.map((e) => e.classId) },
        onlineTest: { deletedAt: null },
      },
      select: {
        id: true,
        classId: true,
        maxScore: true,
        subject: { select: { name: true } },
        onlineTest: { select: testSelect },
      },
    });
    const enrollmentOf = new Map(enrollments.map((e) => [e.classId, e.id]));
    const attempts = await this.prisma.testAttempt.findMany({
      where: {
        assessmentId: { in: assessments.map((a) => a.id) },
        enrollmentId: { in: enrollments.map((e) => e.id) },
      },
    });
    for (const a of attempts) await this.finaliseIfExpired(tenantId, a);
    const fresh = await this.prisma.testAttempt.findMany({
      where: { id: { in: attempts.map((a) => a.id) } },
      select: { id: true, assessmentId: true, deadlineAt: true, submittedAt: true },
    });
    const attemptOf = new Map(fresh.map((a) => [a.assessmentId, a]));
    const now = new Date();

    const rows = await Promise.all(
      assessments.map(async (a) => {
        const t = a.onlineTest!;
        const attempt = attemptOf.get(a.id) ?? null;
        const released = attempt?.submittedAt
          ? await this.isReleased(t, attempt.id, a.id, enrollmentOf.get(a.classId)!)
          : false;
        let score: number | null = null;
        if (released) {
          const s = await this.prisma.assessmentScore.findUnique({
            where: {
              assessmentId_enrollmentId: {
                assessmentId: a.id,
                enrollmentId: enrollmentOf.get(a.classId)!,
              },
            },
            select: { score: true },
          });
          score = s ? Number(s.score) : null;
        }
        return {
          id: t.id,
          title: t.title,
          subject: a.subject.name,
          opensAt: t.opensAt,
          closesAt: t.closesAt,
          durationMinutes: t.durationMinutes,
          outOf: Number(a.maxScore),
          window: windowState(t, now),
          attempt: attempt
            ? { deadlineAt: attempt.deadlineAt, submittedAt: attempt.submittedAt }
            : null,
          released,
          score,
        };
      }),
    );
    return rows.sort((x, y) => +new Date(y.opensAt) - +new Date(x.opensAt));
  }

  /** Starts (or picks up) the student's attempt and returns the paper to answer. */
  async start(tenantId: string, studentId: string, id: string) {
    const { test, assessment, enrollmentId } = await this.forStudent(tenantId, studentId, id);
    const now = new Date();
    const existing = await this.prisma.testAttempt.findUnique({
      where: { onlineTestId_enrollmentId: { onlineTestId: id, enrollmentId } },
    });
    if (!existing) {
      if (now < test.opensAt) throw new ForbiddenException('This test has not opened yet');
      if (now >= test.closesAt) throw new ForbiddenException('This test has closed');
      const questions = await this.questions(test.examPaperId);
      const deadline = new Date(
        Math.min(now.getTime() + test.durationMinutes * 60_000, test.closesAt.getTime()),
      );
      try {
        await this.prisma.testAttempt.create({
          data: {
            tenantId,
            onlineTestId: id,
            assessmentId: assessment.id,
            enrollmentId,
            startedAt: now,
            deadlineAt: deadline,
            layout: buildLayout(questions, test) as unknown as Prisma.InputJsonValue,
          },
        });
      } catch (e) {
        // Two tabs pressing Start at once: the second simply picks up the first.
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      }
    }
    return this.paperFor(tenantId, studentId, id);
  }

  /** The paper as this student sees it, with their answers so far. */
  async paperFor(tenantId: string, studentId: string, id: string) {
    const { test, enrollmentId } = await this.forStudent(tenantId, studentId, id);
    let attempt = await this.prisma.testAttempt.findUnique({
      where: { onlineTestId_enrollmentId: { onlineTestId: id, enrollmentId } },
    });
    if (!attempt) throw new NotFoundException('Start the test first');
    attempt = await this.finaliseIfExpired(tenantId, attempt);
    const questions = await this.questions(test.examPaperId);
    const byId = new Map(questions.map((q) => [q.questionId, q]));
    const layout = layoutOf(attempt.layout).filter((e) => byId.has(e.questionId));
    const sections = await this.sections(test.examPaperId);
    return {
      id: test.id,
      title: test.title,
      durationMinutes: test.durationMinutes,
      serverNow: new Date(),
      startedAt: attempt.startedAt,
      deadlineAt: attempt.deadlineAt,
      submittedAt: attempt.submittedAt,
      savedAt: attempt.savedAt,
      sections,
      imageUrls: attempt.submittedAt ? {} : await this.imageUrls(tenantId, questions),
      // Once submitted, the questions are not sent again.
      questions: attempt.submittedAt
        ? []
        : layout.map((entry, i) => {
            const q = byId.get(entry.questionId)!;
            return {
              number: i + 1,
              questionId: q.questionId,
              sectionId: q.sectionId,
              type: q.type,
              marks: q.marks,
              content: studentContent(q, entry),
            };
          }),
      answers: attempt.submittedAt ? {} : answersOf(attempt.answers),
    };
  }

  async saveAnswers(tenantId: string, studentId: string, id: string, dto: SaveAnswersDto) {
    const { test, enrollmentId } = await this.forStudent(tenantId, studentId, id);
    const attempt = await this.prisma.testAttempt.findUnique({
      where: { onlineTestId_enrollmentId: { onlineTestId: id, enrollmentId } },
    });
    if (!attempt) throw new NotFoundException('Start the test first');
    if (attempt.submittedAt) throw new ConflictException('This test has been handed in');
    if (Date.now() > attempt.deadlineAt.getTime() + GRACE_MS) {
      await this.finaliseIfExpired(tenantId, attempt);
      throw new ConflictException('Time is up: your answers were handed in');
    }
    const entries = Object.entries(dto.answers);
    if (entries.length > 300) throw new BadRequestException('Too many answers at once');
    const questions = await this.questions(test.examPaperId);
    const byId = new Map(questions.map((q) => [q.questionId, q]));
    const inLayout = new Set(layoutOf(attempt.layout).map((e) => e.questionId));
    const next: Answers = { ...answersOf(attempt.answers) };
    for (const [questionId, value] of entries) {
      const q = byId.get(questionId);
      if (!q || !inLayout.has(questionId))
        throw new BadRequestException('A question is not on this test');
      const clean = cleanAnswer(q, value);
      if (clean === null) delete next[questionId];
      else next[questionId] = clean;
    }
    const savedAt = new Date();
    await this.prisma.testAttempt.update({
      where: { id: attempt.id },
      data: {
        answers: next as Prisma.InputJsonValue,
        savedAt,
        ...(dto.focusLosses !== undefined
          ? { focusLosses: Math.max(attempt.focusLosses, dto.focusLosses) }
          : {}),
      },
    });
    return { savedAt, deadlineAt: attempt.deadlineAt, answered: Object.keys(next).length };
  }

  async submit(tenantId: string, studentId: string, id: string) {
    const { enrollmentId } = await this.forStudent(tenantId, studentId, id);
    const attempt = await this.prisma.testAttempt.findUnique({
      where: { onlineTestId_enrollmentId: { onlineTestId: id, enrollmentId } },
    });
    if (!attempt) throw new NotFoundException('Start the test first');
    if (!attempt.submittedAt) {
      const late = Date.now() > attempt.deadlineAt.getTime() + GRACE_MS;
      await this.handIn(tenantId, attempt, late ? attempt.deadlineAt : new Date());
    }
    return this.result(tenantId, studentId, id);
  }

  /** The student's marks, once the school releases them. */
  async result(tenantId: string, studentId: string, id: string) {
    const { test, assessment, enrollmentId } = await this.forStudent(tenantId, studentId, id);
    let attempt = await this.prisma.testAttempt.findUnique({
      where: { onlineTestId_enrollmentId: { onlineTestId: id, enrollmentId } },
    });
    if (!attempt) throw new NotFoundException('You have not sat this test');
    attempt = await this.finaliseIfExpired(tenantId, attempt);
    const base = {
      id: test.id,
      title: test.title,
      submittedAt: attempt.submittedAt,
      release: test.release,
      closesAt: test.closesAt,
    };
    if (!attempt.submittedAt) return { ...base, released: false as const, handedIn: false };
    if (!(await this.isReleased(test, attempt.id, assessment.id, enrollmentId))) {
      return { ...base, released: false as const, handedIn: true };
    }
    const questions = await this.questions(test.examPaperId);
    const marks = await this.prisma.questionScore.findMany({
      where: { assessmentId: assessment.id, enrollmentId },
      select: { questionId: true, score: true },
    });
    const markOf = new Map(marks.map((m) => [m.questionId, Number(m.score)]));
    const answers = answersOf(attempt.answers);
    const byId = new Map(questions.map((q) => [q.questionId, q]));
    const layout = layoutOf(attempt.layout).filter((e) => byId.has(e.questionId));
    return {
      ...base,
      released: true as const,
      handedIn: true,
      score: round2([...markOf.values()].reduce((a, b) => a + b, 0)),
      outOf: round2(questions.reduce((t, q) => t + q.marks, 0)),
      imageUrls: await this.imageUrls(tenantId, questions),
      questions: layout.map((entry, i) => {
        const q = byId.get(entry.questionId)!;
        const auto = AUTO_MARKED.has(q.type);
        return {
          number: i + 1,
          questionId: q.questionId,
          type: q.type,
          marks: q.marks,
          content: studentContent(q, entry),
          answer: answers[q.questionId] ?? null,
          mark: markOf.get(q.questionId) ?? null,
          correct: auto ? correctAnswer(q) : null,
          explanation: explanationOf(q.content),
        };
      }),
    };
  }

  // ── Internals ──────────────────────────────────────────────────────────

  private async test(tenantId: string, id: string) {
    const test = await this.prisma.onlineTest.findFirst({
      where: { id, tenantId, deletedAt: null },
    });
    if (!test) throw new NotFoundException('Online test not found');
    return test;
  }

  private async attempt(tenantId: string, testId: string, attemptId: string) {
    const attempt = await this.prisma.testAttempt.findFirst({
      where: { id: attemptId, onlineTestId: testId, tenantId },
    });
    if (!attempt) throw new NotFoundException('Attempt not found');
    return attempt;
  }

  private enrollmentsOf(tenantId: string, studentId: string) {
    return this.prisma.enrollment.findMany({
      where: { tenantId, studentId, status: 'ENROLLED' },
      select: { id: true, classId: true },
    });
  }

  /** The test, the student's class's assessment and enrollment; 404 if not theirs. */
  private async forStudent(tenantId: string, studentId: string, id: string) {
    const test = await this.test(tenantId, id);
    const enrollments = await this.enrollmentsOf(tenantId, studentId);
    const assessment = await this.prisma.assessment.findFirst({
      where: {
        tenantId,
        onlineTestId: id,
        deletedAt: null,
        classId: { in: enrollments.map((e) => e.classId) },
      },
      select: { id: true, classId: true },
    });
    if (!assessment) throw new NotFoundException('Online test not found');
    const enrollmentId = enrollments.find((e) => e.classId === assessment.classId)!.id;
    return { test, assessment, enrollmentId };
  }

  /** The paper's questions in the paper's order, with marks as set on the paper. */
  async questions(paperId: string): Promise<PaperQuestion[]> {
    const paper = await this.prisma.examPaper.findUnique({
      where: { id: paperId },
      select: {
        sections: true,
        items: {
          select: {
            questionId: true,
            sectionId: true,
            position: true,
            marks: true,
            question: { select: { marks: true, type: true, content: true } },
          },
        },
      },
    });
    if (!paper) throw new NotFoundException('Paper not found');
    const order = (Array.isArray(paper.sections) ? (paper.sections as { id: string }[]) : []).map(
      (s) => s.id,
    );
    return [...paper.items]
      .sort(
        (a, b) =>
          order.indexOf(a.sectionId) - order.indexOf(b.sectionId) || a.position - b.position,
      )
      .map((item) => ({
        questionId: item.questionId,
        sectionId: item.sectionId,
        type: item.question.type,
        marks: Number(item.marks ?? item.question.marks),
        content: contentOf(item.question.content),
      }));
  }

  private async sections(paperId: string) {
    const paper = await this.prisma.examPaper.findUnique({
      where: { id: paperId },
      select: { sections: true },
    });
    return (Array.isArray(paper?.sections) ? paper.sections : []) as {
      id: string;
      title?: string;
      instructions?: string;
    }[];
  }

  private async imageUrls(tenantId: string, questions: PaperQuestion[]) {
    const ids = [...new Set(questions.flatMap((q) => imageIdsOf(q.content)))];
    if (ids.length === 0) return {};
    return this.images.urls(tenantId, ids);
  }

  /** Hands in every attempt of a test whose time ran out without a submit. */
  private async finaliseExpired(tenantId: string, testId: string) {
    const expired = await this.prisma.testAttempt.findMany({
      where: {
        onlineTestId: testId,
        submittedAt: null,
        deadlineAt: { lt: new Date(Date.now() - GRACE_MS) },
      },
    });
    for (const a of expired) await this.handIn(tenantId, a, a.deadlineAt);
  }

  private async finaliseIfExpired(tenantId: string, attempt: TestAttempt): Promise<TestAttempt> {
    if (attempt.submittedAt || Date.now() <= attempt.deadlineAt.getTime() + GRACE_MS)
      return attempt;
    return this.handIn(tenantId, attempt, attempt.deadlineAt);
  }

  /** Records the hand-in once (a racing second call does nothing) and marks what it can. */
  private async handIn(tenantId: string, attempt: TestAttempt, at: Date): Promise<TestAttempt> {
    const { count } = await this.prisma.testAttempt.updateMany({
      where: { id: attempt.id, submittedAt: null },
      data: { submittedAt: at },
    });
    if (count === 1) {
      const test = await this.prisma.onlineTest.findUniqueOrThrow({
        where: { id: attempt.onlineTestId },
        select: { examPaperId: true },
      });
      const questions = await this.questions(test.examPaperId);
      const answers = answersOf(attempt.answers);
      const writes = questions.flatMap((q) => {
        const mark = autoMark(q, answers[q.questionId] as AnswerValue | undefined);
        return mark === null ? [] : [this.upsertMark(tenantId, attempt, q.questionId, mark)];
      });
      await this.prisma.$transaction(writes);
      await this.storeTotal(tenantId, attempt);
    }
    return this.prisma.testAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
  }

  private upsertMark(tenantId: string, attempt: TestAttempt, questionId: string, score: number) {
    const { assessmentId, enrollmentId } = attempt;
    return this.prisma.questionScore.upsert({
      where: { assessmentId_enrollmentId_questionId: { assessmentId, enrollmentId, questionId } },
      create: { tenantId, assessmentId, enrollmentId, questionId, score },
      update: { score },
    });
  }

  /** The assessment mark is the sum of the question marks so far. */
  private async storeTotal(tenantId: string, attempt: TestAttempt) {
    const { assessmentId, enrollmentId } = attempt;
    const sum = await this.prisma.questionScore.aggregate({
      where: { assessmentId, enrollmentId },
      _sum: { score: true },
    });
    const score = round2(Number(sum._sum.score ?? 0));
    await this.prisma.assessmentScore.upsert({
      where: { assessmentId_enrollmentId: { assessmentId, enrollmentId } },
      create: { tenantId, assessmentId, enrollmentId, score },
      update: { score },
    });
  }

  /** Whether a student may see their marks now. */
  private async isReleased(
    test: { release: string; releasedAt: Date | null; closesAt: Date; examPaperId: string },
    _attemptId: string,
    assessmentId: string,
    enrollmentId: string,
  ): Promise<boolean> {
    if (test.releasedAt) return true;
    if (test.release === 'IMMEDIATELY') return true;
    if (test.release === 'MANUAL') return false;
    // AFTER_CLOSE: once the window has closed and every written answer is marked.
    if (Date.now() < test.closesAt.getTime()) return false;
    const questions = await this.questions(test.examPaperId);
    const manual = questions.filter((q) => !AUTO_MARKED.has(q.type)).map((q) => q.questionId);
    if (manual.length === 0) return true;
    const marked = await this.prisma.questionScore.count({
      where: { assessmentId, enrollmentId, questionId: { in: manual } },
    });
    return marked >= manual.length;
  }
}

const testSelect = {
  id: true,
  examPaperId: true,
  title: true,
  opensAt: true,
  closesAt: true,
  durationMinutes: true,
  shuffleQuestions: true,
  shuffleOptions: true,
  release: true,
  releasedAt: true,
  createdAt: true,
  paper: {
    select: {
      id: true,
      title: true,
      subject: { select: { id: true, name: true } },
      grade: { select: { id: true, name: true } },
    },
  },
} satisfies Prisma.OnlineTestSelect;

const assessmentSelect = {
  id: true,
  seriesId: true,
  class: { select: { id: true, name: true, grade: { select: { name: true } } } },
} satisfies Prisma.AssessmentSelect;

function classOf(a: {
  id: string;
  class: { id: string; name: string; grade: { name: string } | null };
}) {
  return {
    assessmentId: a.id,
    classId: a.class.id,
    name: [a.class.grade?.name, a.class.name].filter(Boolean).join(' '),
  };
}

function windowState(t: { opensAt: Date; closesAt: Date }, now: Date) {
  return now < t.opensAt ? 'upcoming' : now < t.closesAt ? 'open' : 'closed';
}

function checkWindow(opensAt: Date, closesAt: Date, minutes: number, started = false) {
  if (Number.isNaN(+opensAt) || Number.isNaN(+closesAt)) {
    throw new BadRequestException('Give the opening and closing times');
  }
  if (closesAt <= opensAt) throw new BadRequestException('The test must close after it opens');
  if (closesAt.getTime() - opensAt.getTime() < minutes * 60_000) {
    throw new BadRequestException('The window is shorter than the time allowed');
  }
  if (!started && closesAt.getTime() < Date.now()) {
    throw new BadRequestException('The closing time has already passed');
  }
  if (closesAt.getTime() - opensAt.getTime() > 31 * 24 * 3600_000) {
    throw new BadRequestException('A test can stay open for at most 31 days');
  }
  return { opensAt, closesAt };
}

function explanationOf(content: QuestionContent): string | null {
  return 'explanation' in content && content.explanation ? content.explanation : null;
}

/** The stored order, or none if the row holds something else. */
function layoutOf(value: Prisma.JsonValue): LayoutEntry[] {
  return Array.isArray(value)
    ? (value as unknown[]).filter(
        (e): e is LayoutEntry =>
          !!e && typeof e === 'object' && typeof (e as LayoutEntry).questionId === 'string',
      )
    : [];
}

function answersOf(value: Prisma.JsonValue | null): Answers {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Answers) : {};
}

/** Question content is checked on every write; anything else reads as an empty question. */
function contentOf(value: Prisma.JsonValue): QuestionContent {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as unknown as QuestionContent)
    : { stem: '', answer: '', lines: 3 };
}
