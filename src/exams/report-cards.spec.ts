import { buildReportCards, fillFromBank, pickComment, suggestedComments } from './report-cards';
import { analyseResults, Scheme } from './results-analysis';

const kcse: Scheme = {
  type: 'LETTER',
  bands: [
    { label: 'A', order: 1, minScore: 80, maxScore: 100, points: 12, remark: 'Excellent' },
    { label: 'B', order: 2, minScore: 60, maxScore: 79.99, points: 9, remark: 'Good' },
    { label: 'C', order: 3, minScore: 40, maxScore: 59.99, points: 6, remark: 'Fair' },
    { label: 'E', order: 4, minScore: 0, maxScore: 39.99, points: 1, remark: 'Weak' },
  ] as never,
};
const cbc: Scheme = {
  type: 'COMPETENCY',
  bands: [
    { label: 'EE', order: 1, minScore: 75, maxScore: 100, points: null, remark: 'Exceeding expectations' },
    { label: 'ME', order: 2, minScore: 50, maxScore: 74.99, points: null, remark: 'Meeting expectations' },
    { label: 'AE', order: 3, minScore: 25, maxScore: 49.99, points: null, remark: 'Approaching expectations' },
    { label: 'BE', order: 4, minScore: 0, maxScore: 24.99, points: null, remark: 'Below expectations' },
  ] as never,
};
const subjects = [
  { id: 'mat', code: 'MAT', name: 'Mathematics' },
  { id: 'eng', code: 'ENG', name: 'English' },
];

function input(scheme: Scheme) {
  const students = [
    { enrollmentId: 'e1', studentId: 's1', classId: 'east', admissionNumber: '1', name: 'Amina' },
    { enrollmentId: 'e2', studentId: 's2', classId: 'east', admissionNumber: '2', name: 'Brian' },
    { enrollmentId: 'e3', studentId: 's3', classId: 'west', admissionNumber: '3', name: 'Chebet' },
  ];
  const assessments = [
    { id: 'm-east', classId: 'east', subjectId: 'mat', maxScore: 100 },
    { id: 'm-west', classId: 'west', subjectId: 'mat', maxScore: 100 },
    { id: 'e-east', classId: 'east', subjectId: 'eng', maxScore: 50 },
    { id: 'e-west', classId: 'west', subjectId: 'eng', maxScore: 50 },
  ];
  const scores = [
    { assessmentId: 'm-east', enrollmentId: 'e1', score: 90 },
    { assessmentId: 'm-east', enrollmentId: 'e2', score: 55 },
    { assessmentId: 'm-west', enrollmentId: 'e3', score: 90 },
    { assessmentId: 'e-east', enrollmentId: 'e1', score: 30 },
    { assessmentId: 'e-east', enrollmentId: 'e2', score: 45 },
    { assessmentId: 'e-west', enrollmentId: 'e3', score: 10 },
  ];
  const analysis = analyseResults({
    scheme,
    subjects,
    classes: [
      { id: 'east', name: 'East' },
      { id: 'west', name: 'West' },
    ],
    assessments,
    students,
    scores,
  });
  return {
    analysis,
    scheme,
    subjects,
    teachers: new Map([['east:mat', 'Mr Otieno']]),
    remarks: new Map([
      [
        'e1',
        {
          classTeacherComment: 'Keep it up.',
          principalComment: null,
          subjectComments: { mat: 'Excellent.' },
          competencies: { Citizenship: 'EE' },
        },
      ],
    ]),
  };
}

describe('buildReportCards', () => {
  it('gives subject positions across the whole level, ties sharing a place', () => {
    const cards = buildReportCards(input(kcse));
    const amina = cards.find((c) => c.name === 'Amina')!;
    const chebet = cards.find((c) => c.name === 'Chebet')!;
    const mat = (c: typeof amina) => c.subjects.find((s) => s.id === 'mat')!;
    expect(mat(amina)).toMatchObject({ pct: 90, grade: 'A', position: 1, outOf: 3, descriptor: 'Excellent' });
    expect(mat(chebet).position).toBe(1); // tied on 90%
    expect(amina.subjects.find((s) => s.id === 'eng')).toMatchObject({ pct: 60, position: 2 });
  });

  it('carries overall and class positions with their counts', () => {
    const cards = buildReportCards(input(kcse));
    const brian = cards.find((c) => c.name === 'Brian')!;
    expect(brian.outOf).toBe(3);
    expect(brian.classOutOf).toBe(2);
    expect(brian.classPosition).not.toBeNull();
  });

  it('filters to one stream but keeps level-wide positions', () => {
    const cards = buildReportCards({ ...input(kcse), classId: 'west' });
    expect(cards.map((c) => c.name)).toEqual(['Chebet']);
    expect(cards[0].outOf).toBe(3);
  });

  it('fills teacher, saved remarks, attendance days and fee balance', () => {
    const cards = buildReportCards({
      ...input(kcse),
      attendance: new Map([['e1', { present: 50, absent: 2, late: 3, excused: 1 }]]),
      fees: new Map([['s1', 1500]]),
    });
    const amina = cards.find((c) => c.name === 'Amina')!;
    expect(amina.subjects.find((s) => s.id === 'mat')).toMatchObject({
      teacher: 'Mr Otieno',
      comment: 'Excellent.',
    });
    expect(amina.classTeacherComment).toBe('Keep it up.');
    expect(amina.attendance).toEqual({ present: 50, absent: 2, late: 3, excused: 1, days: 56 });
    expect(amina.feeBalance).toBe(1500);
    expect(cards.find((c) => c.name === 'Brian')!.feeBalance).toBe(0);
    expect(amina.competencies).toEqual({}); // not a CBC card
  });

  it('gives CBC cards levels and descriptors, no marks or positions', () => {
    const cards = buildReportCards(input(cbc));
    const amina = cards.find((c) => c.name === 'Amina')!;
    expect(amina.subjects.find((s) => s.id === 'mat')).toMatchObject({
      pct: null,
      grade: 'EE',
      descriptor: 'Exceeding expectations',
      position: null,
      outOf: null,
    });
    expect(amina).toMatchObject({ position: null, outOf: null, mean: null, meanGrade: null });
    expect(amina.competencies).toEqual({ Citizenship: 'EE' });
  });
});

describe('comment bank', () => {
  const bank = [
    { kind: 'SUBJECT' as const, band: 'A', text: 'Superb.' },
    { kind: 'SUBJECT' as const, band: null, text: 'Keep working.' },
    { kind: 'CLASS_TEACHER' as const, band: null, text: 'A good term.' },
  ];

  it('prefers a remark for the grade, then one for any grade', () => {
    expect(pickComment(bank, 'SUBJECT', 'A', 'x')).toBe('Superb.');
    expect(pickComment(bank, 'SUBJECT', 'C', 'x')).toBe('Keep working.');
    expect(pickComment(bank, 'PRINCIPAL', 'A', 'x')).toBeNull();
  });

  it('fills only blank remarks', () => {
    const cards = buildReportCards(input(kcse));
    const amina = cards.find((c) => c.name === 'Amina')!;
    const f = fillFromBank(amina, bank, false);
    expect(f.subjectComments).toEqual({ eng: 'Keep working.' }); // maths already has one
    expect(f.classTeacher).toBeNull(); // already written
    expect(f.principal).toBeNull(); // nothing in the bank
  });

  it('suggests remarks for every KCSE grade and CBC level', () => {
    const s = suggestedComments();
    for (const band of ['A', 'B+', 'C-', 'E', 'EE', 'BE']) {
      for (const kind of ['SUBJECT', 'CLASS_TEACHER', 'PRINCIPAL'] as const) {
        expect(s.some((e) => e.band === band && e.kind === kind)).toBe(true);
      }
    }
  });
});
