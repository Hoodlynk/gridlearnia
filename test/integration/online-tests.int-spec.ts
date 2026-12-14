import { DbScopes } from '../../src/prisma/db-scope';
import { bootApp, TestApp } from './support/app';
import { seedSchool, SeededSchool } from './support/seed';

/**
 * Student logins and online tests end to end, through the real app: a school
 * gives a student a login, sets a paper as a test, the student signs in,
 * sits it and sees their marks; a teacher marks the written answer.
 */
describe('online tests', () => {
  let t: TestApp;
  let school: SeededSchool;
  let admin: string;
  let studentId: string;
  let classId: string;
  let paperId: string;
  const ids = { mcq: '', fill: '', essay: '' };

  const platform = <T>(fn: () => Promise<T>) => DbScopes.asPlatform('test setup', fn);
  const api = (method: string, url: string, token?: string, body?: unknown) =>
    t.request(method, `/api/v1${url}`, token, body);

  beforeAll(async () => {
    t = await bootApp('off');
    school = await seedSchool(t.prisma, 'OT');
    admin = await t.tokenFor(school.adminId, school.tenantId);
    const tenantId = school.tenantId;
    const seeded = school.rows.get('Class') as {
      campusId: string;
      gradeId: string;
      academicYearId: string;
    };
    const subject = school.rows.get('Subject') as { id: string };

    await platform(async () => {
      // A class of its own: the seed's class already has a test and a student.
      const klass = await t.prisma.class.create({
        data: {
          tenantId,
          campusId: seeded.campusId,
          gradeId: seeded.gradeId,
          academicYearId: seeded.academicYearId,
          name: 'Online',
        },
      });
      classId = klass.id;
      // The seed links its sample student to the admin; this admin is staff only.
      await t.prisma.student.updateMany({
        where: { tenantId, userId: school.adminId },
        data: { userId: null },
      });
      const student = await t.prisma.student.create({
        data: {
          tenantId,
          campusId: klass.campusId,
          admissionNumber: 'OT-0007',
          firstName: 'Achieng',
          lastName: 'Otieno',
          status: 'ACTIVE',
        },
      });
      studentId = student.id;
      await t.prisma.enrollment.create({
        data: {
          tenantId,
          studentId,
          classId,
          academicYearId: klass.academicYearId,
          campusId: klass.campusId,
          status: 'ENROLLED',
        },
      });
      const q = (
        type: 'MULTIPLE_CHOICE' | 'FILL_BLANK' | 'ESSAY',
        marks: number,
        content: object,
      ) =>
        t.prisma.question.create({
          data: { tenantId, subjectId: subject.id, type, marks, content, searchText: type },
        });
      const mcq = await q('MULTIPLE_CHOICE', 2, {
        stem: 'Capital of Kenya?',
        options: [
          { text: 'Mombasa', correct: false },
          { text: 'Nairobi', correct: true },
        ],
      });
      const fill = await q('FILL_BLANK', 2, {
        stem: 'Lake ___ and ___',
        answers: ['Victoria', 'Turkana'],
      });
      const essay = await q('ESSAY', 6, {
        stem: 'Describe the water cycle',
        answer: 'evaporation',
        lines: 10,
      });
      Object.assign(ids, { mcq: mcq.id, fill: fill.id, essay: essay.id });
      const paper = await t.prisma.examPaper.create({
        data: {
          tenantId,
          subjectId: subject.id,
          title: 'CAT 1',
          sections: [{ id: 'A', title: 'Section A' }],
          items: {
            create: [mcq, fill, essay].map((qq, i) => ({
              questionId: qq.id,
              sectionId: 'A',
              position: i,
            })),
          },
        },
      });
      paperId = paper.id;
    });
  });
  afterAll(() => t.close());

  let password = '';
  let studentToken = '';
  let testId = '';

  it('gives the student a login and lets them sign in with it, and only with it', async () => {
    const issued = await api('POST', `/sis/students/${studentId}/login`, admin);
    expect(issued.status).toBe(200);
    password = issued.json().data.password;
    expect(issued.json().data).toMatchObject({
      admissionNumber: 'OT-0007',
      school: school.subdomain,
      created: true,
    });
    const record = await api('GET', `/sis/students/${studentId}`, admin);
    expect(record.json().data.login).toEqual({ active: true });

    const wrong = await api('POST', '/auth/student/login', undefined, {
      school: school.subdomain,
      admissionNumber: 'OT-0007',
      password: 'not-it',
    });
    expect(wrong.status).toBe(401);

    const ok = await api('POST', '/auth/student/login', undefined, {
      school: school.subdomain.toUpperCase(),
      admissionNumber: 'ot-0007',
      password,
    });
    expect(ok.status).toBe(200);
    studentToken = ok.json().data.accessToken;
    expect(studentToken).toBeTruthy();

    // The placeholder email cannot be used on the email sign-in.
    const email = await api('POST', '/auth/login', undefined, {
      email: `${studentId}@students.gridlearnia.invalid`,
      password,
    });
    expect(email.status).toBe(401);

    const me = await api('GET', '/auth/me', studentToken);
    expect(me.json().data.personas).toEqual(['student']);
  });

  it('keeps students out of staff pages', async () => {
    expect((await api('GET', '/sis/students', studentToken)).status).toBe(403);
    expect((await api('GET', '/exams/online-tests', studentToken)).status).toBe(403);
    expect((await api('GET', '/portal/children', studentToken)).status).toBe(403);
    // And staff out of the student space.
    expect((await api('GET', '/learn/tests', admin)).status).toBe(403);
  });

  it('sets the paper as a test for the class', async () => {
    const now = Date.now();
    const created = await api('POST', '/exams/online-tests', admin, {
      examPaperId: paperId,
      classIds: [classId],
      opensAt: new Date(now - 60_000).toISOString(),
      closesAt: new Date(now + 2 * 3600_000).toISOString(),
      durationMinutes: 30,
      release: 'IMMEDIATELY',
    });
    expect(created.status).toBe(201);
    testId = created.json().data.id;
    expect(created.json().data.summary).toMatchObject({
      students: 1,
      notStarted: 1,
      withoutLogin: 0,
    });
    expect(created.json().data.outOf).toBe(10);
  });

  it('lets the student sit it without ever seeing the answers', async () => {
    const list = await api('GET', '/learn/tests', studentToken);
    expect(list.json().data).toHaveLength(1);
    expect(list.json().data[0]).toMatchObject({ id: testId, window: 'open', attempt: null });

    const started = await api('POST', `/learn/tests/${testId}/start`, studentToken);
    expect(started.status).toBe(200);
    const paper = started.json().data;
    expect(paper.questions).toHaveLength(3);
    expect(started.body).not.toContain('correct');
    expect(started.body).not.toContain('Victoria');
    expect(started.body).not.toContain('evaporation');

    const nairobi = paper.questions
      .find((q: { questionId: string }) => q.questionId === ids.mcq)
      .content.options.find((o: { text: string }) => o.text === 'Nairobi').index;
    const saved = await api('PUT', `/learn/tests/${testId}/answers`, studentToken, {
      answers: { [ids.mcq]: nairobi, [ids.fill]: ['victoria', 'Naivasha'] },
      focusLosses: 2,
    });
    expect(saved.status).toBe(200);
    expect(saved.json().data.answered).toBe(2);

    const bad = await api('PUT', `/learn/tests/${testId}/answers`, studentToken, {
      answers: { [ids.mcq]: 9 },
    });
    expect(bad.status).toBe(400);

    await api('PUT', `/learn/tests/${testId}/answers`, studentToken, {
      answers: { [ids.essay]: 'Water evaporates, condenses into clouds and falls as rain.' },
    });

    const submitted = await api('POST', `/learn/tests/${testId}/submit`, studentToken);
    expect(submitted.status).toBe(200);
    const result = submitted.json().data;
    expect(result).toMatchObject({ released: true, handedIn: true, score: 3, outOf: 10 });
    const essay = result.questions.find((q: { questionId: string }) => q.questionId === ids.essay);
    expect(essay.mark).toBeNull();

    // Handed in: no more changes.
    const late = await api('PUT', `/learn/tests/${testId}/answers`, studentToken, {
      answers: { [ids.mcq]: 0 },
    });
    expect(late.status).toBe(409);
  });

  it('lets a teacher mark the written answer, and the total follows', async () => {
    const detail = await api('GET', `/exams/online-tests/${testId}`, admin);
    const row = detail.json().data.students[0];
    expect(row).toMatchObject({ state: 'submitted', focusLosses: 2, score: 3 });

    const marking = await api(
      'GET',
      `/exams/online-tests/${testId}/attempts/${row.attemptId}`,
      admin,
    );
    expect(marking.json().data.questions.map((q: { autoMarked: boolean }) => q.autoMarked)).toEqual(
      [true, true, false],
    );

    const tooMany = await api(
      'PUT',
      `/exams/online-tests/${testId}/attempts/${row.attemptId}/marks`,
      admin,
      {
        marks: { [ids.essay]: 7 },
      },
    );
    expect(tooMany.status).toBe(400);

    const marked = await api(
      'PUT',
      `/exams/online-tests/${testId}/attempts/${row.attemptId}/marks`,
      admin,
      {
        marks: { [ids.essay]: 5 },
      },
    );
    expect(marked.status).toBe(200);
    expect(marked.json().data.total).toBe(8);

    const after = await api('GET', `/exams/online-tests/${testId}`, admin);
    expect(after.json().data.students[0]).toMatchObject({ state: 'marked', score: 8 });

    const result = await api('GET', `/learn/tests/${testId}/result`, studentToken);
    expect(result.json().data.score).toBe(8);
  });

  it('turns the login off', async () => {
    expect((await api('DELETE', `/sis/students/${studentId}/login`, admin)).status).toBe(200);
    const again = await api('POST', '/auth/student/login', undefined, {
      school: school.subdomain,
      admissionNumber: 'OT-0007',
      password,
    });
    expect(again.status).toBe(401);
    const record = await api('GET', `/sis/students/${studentId}`, admin);
    expect(record.json().data.login).toEqual({ active: false });
  });
});
