import { DbScopes } from '../../src/prisma/db-scope';
import { bootApp, TestApp } from './support/app';
import { seedSchool, SeededSchool } from './support/seed';

/**
 * Printed answer sheets end to end: print them for a class, fetch the layout
 * the reader needs, and send back what was read off a sheet. The marks come
 * from the server's answer key, never from the device.
 */
describe('answer sheets', () => {
  let t: TestApp;
  let school: SeededSchool;
  let admin: string;
  let assessmentId: string;
  let enrollmentId: string;
  let bare: string;
  const ids = { mcq: '', tf: '', essay: '' };

  const platform = <T>(fn: () => Promise<T>) => DbScopes.asPlatform('test setup', fn);
  const api = (method: string, url: string, token?: string, body?: unknown) =>
    t.request(method, `/api/v1${url}`, token, body);

  beforeAll(async () => {
    t = await bootApp('off');
    school = await seedSchool(t.prisma, 'AS');
    admin = await t.tokenFor(school.adminId, school.tenantId);
    const tenantId = school.tenantId;
    const seeded = school.rows.get('Class') as {
      campusId: string;
      gradeId: string;
      academicYearId: string;
    };
    const subject = school.rows.get('Subject') as { id: string };

    await platform(async () => {
      const klass = await t.prisma.class.create({
        data: {
          tenantId,
          campusId: seeded.campusId,
          gradeId: seeded.gradeId,
          academicYearId: seeded.academicYearId,
          name: 'Sheets',
        },
      });
      const student = await t.prisma.student.create({
        data: {
          tenantId,
          campusId: klass.campusId,
          admissionNumber: 'AS-0101',
          firstName: 'Wanjiru',
          lastName: 'Mwangi',
          status: 'ACTIVE',
        },
      });
      const enrollment = await t.prisma.enrollment.create({
        data: {
          tenantId,
          studentId: student.id,
          classId: klass.id,
          academicYearId: klass.academicYearId,
          campusId: klass.campusId,
          status: 'ENROLLED',
        },
      });
      enrollmentId = enrollment.id;
      const q = (
        type: 'MULTIPLE_CHOICE' | 'TRUE_FALSE' | 'ESSAY',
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
          { text: 'Kisumu', correct: false },
        ],
      });
      const tf = await q('TRUE_FALSE', 1, {
        stem: 'Water boils at 100°C at sea level',
        answer: true,
      });
      const essay = await q('ESSAY', 12, { stem: 'Describe the water cycle', answer: 'x' });
      Object.assign(ids, { mcq: mcq.id, tf: tf.id, essay: essay.id });
      const paper = await t.prisma.examPaper.create({
        data: {
          tenantId,
          subjectId: subject.id,
          title: 'CAT 2',
          sections: [{ id: 'A', title: 'Section A' }],
          items: {
            create: [mcq, tf, essay].map((qq, i) => ({
              questionId: qq.id,
              sectionId: 'A',
              position: i,
            })),
          },
        },
      });
      const base = {
        tenantId,
        classId: klass.id,
        subjectId: subject.id,
        academicYearId: klass.academicYearId,
      };
      const assessment = await t.prisma.assessment.create({
        data: { ...base, examPaperId: paper.id, name: 'CAT 2', maxScore: 15 },
      });
      assessmentId = assessment.id;
      bare = (await t.prisma.assessment.create({ data: { ...base, name: 'Oral' } })).id;
    });
  });
  afterAll(() => t.close());

  const url = (path: string, id = assessmentId) => `/exams/assessments/${id}/answer-sheets/${path}`;

  it('prints a sheet for every student, and only for assessments set from a paper', async () => {
    const pdf = await api('GET', url('pdf?version=B'), admin);
    expect(pdf.status).toBe(200);
    expect(pdf.body.startsWith('%PDF-')).toBe(true);
    expect((await api('GET', url('pdf', bare), admin)).status).toBe(400);
    expect((await api('GET', url('pdf'))).status).toBe(401);
  });

  let layout: {
    pages: { rows: { id: string; questionId: string; kind: string; bubbles: unknown[] }[] }[];
    students: { enrollmentId: string }[];
  };

  it('describes where every bubble is without giving the answers away', async () => {
    const res = await api('GET', url('layout?version=A'), admin);
    expect(res.status).toBe(200);
    layout = res.json().data;
    expect(layout.students).toEqual([
      expect.objectContaining({ enrollmentId, name: 'Wanjiru Mwangi' }),
    ]);
    const rows = layout.pages.flatMap((p) => p.rows);
    expect(rows.map((r) => r.id)).toEqual([
      ids.mcq,
      ids.tf,
      `${ids.essay}:tens`,
      `${ids.essay}:units`,
      `${ids.essay}:half`,
    ]);
    expect(res.body).not.toContain('correct');
    expect(res.body).not.toContain('Nairobi');
  });

  it('marks the filled bubbles against the key and records the teacher’s mark', async () => {
    const res = await api('POST', url('scan'), admin, {
      sheets: [
        {
          enrollmentId,
          version: 'A',
          // Version A keeps the teacher's order: B is Nairobi; F is wrong; 1 ten and 0 units, plus a half.
          filled: {
            [ids.mcq]: [1],
            [ids.tf]: [1],
            [`${ids.essay}:tens`]: [1],
            [`${ids.essay}:units`]: [0],
            [`${ids.essay}:half`]: [0],
          },
        },
      ],
    });
    expect(res.status).toBe(200);
    const scores = await platform(() =>
      t.prisma.questionScore.findMany({ where: { enrollmentId } }),
    );
    const byQuestion = Object.fromEntries(scores.map((s) => [s.questionId, Number(s.score)]));
    expect(byQuestion).toEqual({ [ids.mcq]: 2, [ids.tf]: 0, [ids.essay]: 10.5 });
    const total = await platform(() =>
      t.prisma.assessmentScore.findFirst({ where: { assessmentId, enrollmentId } }),
    );
    expect(Number(total?.score)).toBe(12.5);
  });

  it('refuses sheets that do not match the paper or the class', async () => {
    const bad = (filled: object, enrollment = enrollmentId) =>
      api('POST', url('scan'), admin, {
        sheets: [{ enrollmentId: enrollment, version: 'A', filled }],
      });
    expect((await bad({ 'no-such-row': [0] })).status).toBe(400);
    expect((await bad({ [ids.mcq]: [7] })).status).toBe(400);
    expect((await bad({}, '00000000-0000-4000-8000-000000000001')).status).toBe(400);
    const twice = await api('POST', url('scan'), admin, {
      sheets: [
        { enrollmentId, version: 'A', filled: {} },
        { enrollmentId, version: 'B', filled: {} },
      ],
    });
    expect(twice.status).toBe(400);
  });
});
