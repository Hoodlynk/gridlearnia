import { Prisma } from '@prisma/client';
import { bandForPercentage, BandRow } from '../assessment/grading.util';
import { analyseResults, itemAnalysis, ResultsInput, Scheme } from './results-analysis';

const band = (
  label: string,
  order: number,
  min: number,
  max: number,
  points: number | null = null,
): BandRow => ({
  label,
  order,
  minScore: new Prisma.Decimal(min),
  maxScore: new Prisma.Decimal(max),
  points: points == null ? null : new Prisma.Decimal(points),
  remark: null,
});

const KCSE: Scheme = {
  type: 'LETTER',
  bands: [
    band('A', 1, 80, 100, 12),
    band('A-', 2, 75, 79, 11),
    band('B+', 3, 70, 74, 10),
    band('B', 4, 65, 69, 9),
    band('B-', 5, 60, 64, 8),
    band('C+', 6, 55, 59, 7),
    band('C', 7, 50, 54, 6),
    band('C-', 8, 45, 49, 5),
    band('D+', 9, 40, 44, 4),
    band('D', 10, 35, 39, 3),
    band('D-', 11, 30, 34, 2),
    band('E', 12, 0, 29, 1),
  ],
};

const CBC: Scheme = {
  type: 'COMPETENCY',
  bands: [
    band('EE', 1, 80, 100),
    band('ME', 2, 50, 79),
    band('AE', 3, 30, 49),
    band('BE', 4, 0, 29),
  ],
};

describe('bandForPercentage', () => {
  it('grades a percentage that falls between whole-number bands', () => {
    expect(bandForPercentage(KCSE.bands, 79.5)?.label).toBe('A-');
    expect(bandForPercentage(KCSE.bands, 80)?.label).toBe('A');
    expect(bandForPercentage(KCSE.bands, 29.4)?.label).toBe('E');
    expect(bandForPercentage([], 50)).toBeNull();
  });
});

/** Form 3 East and West sit Maths (two papers) and English. */
function form3(scheme: Scheme, previous?: ResultsInput['previous']): ResultsInput {
  const student = (n: number, classId: string) => ({
    enrollmentId: `e${n}`,
    studentId: `s${n}`,
    classId,
    admissionNumber: `KHS-000${n}`,
    name: `Student ${n}`,
  });
  const a = (id: string, classId: string, subjectId: string, maxScore: number) => ({
    id,
    classId,
    subjectId,
    maxScore,
  });
  const score = (assessmentId: string, enrollmentId: string, s: number) => ({
    assessmentId,
    enrollmentId,
    score: s,
  });
  return {
    scheme,
    subjects: [
      { id: 'mat', code: 'MAT', name: 'Mathematics' },
      { id: 'eng', code: 'ENG', name: 'English' },
    ],
    classes: [
      { id: 'east', name: 'East' },
      { id: 'west', name: 'West' },
    ],
    assessments: [
      a('m1e', 'east', 'mat', 80),
      a('m2e', 'east', 'mat', 120),
      a('ene', 'east', 'eng', 100),
      a('m1w', 'west', 'mat', 80),
      a('m2w', 'west', 'mat', 120),
      a('enw', 'west', 'eng', 100),
    ],
    students: [student(1, 'east'), student(2, 'east'), student(3, 'west'), student(4, 'west')],
    scores: [
      // s1: Maths 100/200 = 50 (C, 6); English 82 (A, 12) → 9 points
      score('m1e', 'e1', 40),
      score('m2e', 'e1', 60),
      score('ene', 'e1', 82),
      // s2: Maths 160/200 = 80 (A, 12); English 52 (C, 6) → 9 points, mean 66
      score('m1e', 'e2', 70),
      score('m2e', 'e2', 90),
      score('ene', 'e2', 52),
      // s3: Maths 30/200 = 15 (E, 1); English 40 (D+, 4) → 2.5 points
      score('m1w', 'e3', 10),
      score('m2w', 'e3', 20),
      score('enw', 'e3', 40),
      // s4: English only, 70 (B+, 10)
      score('enw', 'e4', 70),
    ],
    previous,
    teachers: new Map([['east:mat', 'Mr Otieno']]),
  };
}

describe('analyseResults (KCSE points)', () => {
  const previous = new Map([
    [
      's1',
      new Map([
        ['mat', 40],
        ['eng', 70],
      ]),
    ],
  ]);
  const r = analyseResults(form3(KCSE, previous));
  const byId = (id: string) => r.students.find((s) => s.studentId === id)!;

  it('combines papers of a subject as marks over marks possible', () => {
    expect(byId('s1').subjects.mat).toEqual({ pct: 50, label: 'C', points: 6 });
    expect(byId('s2').subjects.mat.pct).toBe(80);
  });

  it('ranks by mean points, then mean percentage, and shares tied places', () => {
    expect(byId('s1').meanPoints).toBe(9);
    expect(byId('s2').meanPoints).toBe(9);
    expect(byId('s1').mean).toBe(66);
    expect(byId('s2').mean).toBe(66);
    expect([byId('s1').position, byId('s2').position]).toEqual([2, 2]);
    expect(byId('s4').position).toBe(1); // 10 points from one subject
    expect(byId('s3').position).toBe(4);
    expect(byId('s3').classPosition).toBe(2);
    expect(byId('s1').meanGrade).toBe('B');
  });

  it('works out change in mean points since the previous series', () => {
    // Before: Maths 40 (D+, 4), English 70 (B+, 10) → 7 points. Now 9.
    expect(byId('s1').change).toBe(2);
    expect(byId('s2').change).toBeNull();
  });

  it('analyses subjects with grade distribution, ranks and teachers', () => {
    const maths = r.subjects.find((s) => s.subject.id === 'mat')!;
    expect(maths.entries).toBe(3);
    expect(maths.meanPoints).toBeCloseTo((6 + 12 + 1) / 3, 3);
    expect(maths.distribution.find((d) => d.label === 'A')!.count).toBe(1);
    expect(maths.highest).toEqual({ pct: 80, name: 'Student 2' });
    expect(maths.teachers).toEqual(['Mr Otieno']);
    expect(r.subjects[0].subject.id).toBe('eng'); // English 8 points beats Maths 6.33
  });

  it('compares streams', () => {
    expect(r.classes.map((c) => c.name)).toEqual(['East', 'West']);
    expect(r.classes[0].meanPoints).toBe(9);
    expect(r.classes[1].subjectMeans.mat).toBe(15);
  });

  it('gives the overall mean grade and its distribution', () => {
    expect(r.overall.entries).toBe(4);
    expect(r.overall.meanPoints).toBeCloseTo((9 + 9 + 2.5 + 10) / 4, 3);
    expect(r.overall.distribution.find((d) => d.label === 'B')!.count).toBe(2);
  });
});

describe('analyseResults (CBC competency)', () => {
  const r = analyseResults(form3(CBC));

  it('reports performance levels without ranks or mean scores', () => {
    expect(r.scheme.ranked).toBe(false);
    for (const s of r.students) {
      expect(s.position).toBeNull();
      expect(s.mean).toBeNull();
    }
    expect(r.subjects.every((s) => s.mean === null)).toBe(true);
    expect(r.students.find((s) => s.studentId === 's1')!.subjects.eng.label).toBe('EE');
  });

  it('gives the share meeting expectations or above', () => {
    const english = r.subjects.find((s) => s.subject.id === 'eng')!;
    // 82 EE, 52 ME, 40 AE, 70 ME → 3 of 4
    expect(english.meetingShare).toBe(75);
    expect(r.overall.distribution).toEqual([
      { label: 'EE', count: 2 },
      { label: 'ME', count: 3 },
      { label: 'AE', count: 1 },
      { label: 'BE', count: 1 },
    ]);
  });
});

describe('itemAnalysis', () => {
  // Ten candidates, strongest first. Q1 everyone gets; Q2 only the strong get;
  // Q3 only the weak get.
  const students = Array.from({ length: 10 }, (_, i) => {
    const strong = i < 5;
    return new Map([
      ['q1', 2],
      ['q2', strong ? 4 : 0],
      ['q3', strong ? 0 : 1],
      ['q4', 3 - Math.floor(i / 4)],
    ]);
  });
  const r = itemAnalysis({
    questions: [
      { id: 'q1', number: 1, marks: 2 },
      { id: 'q2', number: 2, marks: 4 },
      { id: 'q3', number: 3, marks: 2 },
      { id: 'q4', number: 4, marks: 3 },
    ],
    students,
  });
  const q = (n: number) => r.items[n - 1];

  it('finds facility and flags questions everyone got', () => {
    expect(q(1).facility).toBe(1);
    expect(q(1).flags).toContain('easy');
    expect(q(1).fullMarks).toBe(10);
  });

  it('measures discrimination between the top and bottom 27%', () => {
    expect(q(2).discrimination).toBe(1);
    expect(q(3).discrimination).toBeLessThan(0);
    expect(q(3).flags).toContain('negative');
    expect(q(3).flags).toContain('hard');
  });

  it('summarises the paper', () => {
    expect(r.candidates).toBe(10);
    expect(r.outOf).toBe(11);
    expect(r.reliability).not.toBeNull();
  });

  it('withholds discrimination for small groups', () => {
    const small = itemAnalysis({
      questions: [{ id: 'q1', number: 1, marks: 2 }],
      students: students.slice(0, 4),
    });
    expect(small.items[0].discrimination).toBeNull();
    expect(small.reliability).toBeNull();
  });
});
