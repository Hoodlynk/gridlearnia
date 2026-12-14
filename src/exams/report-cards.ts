import { CommentKind } from '@prisma/client';
import { positions, ResultsAnalysis, Scheme, schemeTraits } from './results-analysis';

/**
 * Report cards built from an exam series' results: per subject the mark,
 * grade, position in the subject and the teacher's remark; overall the mean
 * grade, positions and change since the last series; and the term's
 * attendance, remarks and (optionally) fee balance. Pure, so it is tested
 * without a database.
 *
 * Under a competency scheme (CBC) there are no positions or mean scores, and
 * the card carries ratings of the core competencies and values instead.
 */

/** CBC core competencies and values (KICD Basic Education Curriculum Framework). */
export const CORE_COMPETENCIES = [
  'Communication and collaboration',
  'Critical thinking and problem solving',
  'Imagination and creativity',
  'Citizenship',
  'Digital literacy',
  'Learning to learn',
  'Self-efficacy',
] as const;

export const CORE_VALUES = [
  'Love',
  'Responsibility',
  'Respect',
  'Unity',
  'Peace',
  'Patriotism',
  'Integrity',
  'Social justice',
] as const;

export interface Remarks {
  classTeacherComment: string | null;
  principalComment: string | null;
  subjectComments: Record<string, string>;
  competencies: Record<string, string>;
}

export interface Attendance {
  present: number;
  absent: number;
  late: number;
  excused: number;
}

export interface CardSubject {
  id: string;
  code: string;
  name: string;
  pct: number | null;
  grade: string | null;
  points: number | null;
  /** The band's description: "Exceeding expectations", "Very good". */
  descriptor: string | null;
  position: number | null;
  outOf: number | null;
  teacher: string | null;
  comment: string;
}

export interface ReportCard {
  enrollmentId: string;
  studentId: string;
  admissionNumber: string;
  name: string;
  classId: string;
  className: string;
  subjects: CardSubject[];
  total: number | null;
  mean: number | null;
  meanPoints: number | null;
  meanGrade: string | null;
  position: number | null;
  outOf: number | null;
  classPosition: number | null;
  classOutOf: number | null;
  change: number | null;
  previousMean: number | null;
  previousMeanPoints: number | null;
  attendance: (Attendance & { days: number }) | null;
  classTeacherComment: string;
  principalComment: string;
  competencies: Record<string, string>;
  feeBalance: number | null;
}

export interface BuildInput {
  analysis: Pick<ResultsAnalysis, 'students' | 'subjects' | 'scheme'>;
  scheme: Scheme;
  subjects: { id: string; code: string; name: string }[];
  /** Subject teachers, keyed `${classId}:${subjectId}`. */
  teachers: Map<string, string>;
  remarks: Map<string, Remarks>;
  attendance?: Map<string, Attendance>;
  /** Fee balances by student id; omitted when the school doesn't print them. */
  fees?: Map<string, number>;
  /** Only this stream's cards; positions stay level-wide. */
  classId?: string;
}

export function buildReportCards(input: BuildInput): ReportCard[] {
  const traits = schemeTraits(input.scheme);
  const students = input.analysis.students;
  const descriptor = new Map(input.scheme.bands.map((b) => [b.label, b.remark ?? null]));

  // Position in each subject across the whole level, ties sharing a place.
  const subjectPos = new Map<string, Map<string, number>>();
  const subjectEntries = new Map<string, number>();
  if (traits.ranked) {
    for (const subject of input.subjects) {
      const sat = students.filter((s) => s.subjects[subject.id]);
      subjectEntries.set(subject.id, sat.length);
      const ranks = positions(sat, (s) => [s.subjects[subject.id].pct]);
      subjectPos.set(subject.id, new Map(sat.map((s) => [s.enrollmentId, ranks.get(s)!])));
    }
  }
  const classSize = new Map<string, number>();
  for (const s of students) classSize.set(s.classId, (classSize.get(s.classId) ?? 0) + 1);

  return students
    .filter((s) => !input.classId || s.classId === input.classId)
    .map((s) => {
      const remarks = input.remarks.get(s.enrollmentId);
      const subjects: CardSubject[] = input.subjects
        .filter((subject) => s.subjects[subject.id])
        .map((subject) => {
          const g = s.subjects[subject.id];
          return {
            id: subject.id,
            code: subject.code,
            name: subject.name,
            pct: traits.competency ? null : g.pct,
            grade: g.label,
            points: g.points == null ? null : Number(g.points),
            descriptor: g.label ? (descriptor.get(g.label) ?? null) : null,
            position: subjectPos.get(subject.id)?.get(s.enrollmentId) ?? null,
            outOf: traits.ranked ? (subjectEntries.get(subject.id) ?? null) : null,
            teacher: input.teachers.get(`${s.classId}:${subject.id}`) ?? null,
            comment: remarks?.subjectComments[subject.id] ?? '',
          };
        });
      const att = input.attendance?.get(s.enrollmentId);
      return {
        enrollmentId: s.enrollmentId,
        studentId: s.studentId,
        admissionNumber: s.admissionNumber,
        name: s.name,
        classId: s.classId,
        className: s.className,
        subjects,
        total: s.total,
        mean: s.mean,
        meanPoints: s.meanPoints,
        meanGrade: s.meanGrade,
        position: s.position,
        outOf: traits.ranked ? students.length : null,
        classPosition: s.classPosition,
        classOutOf: traits.ranked ? (classSize.get(s.classId) ?? null) : null,
        change: s.change,
        previousMean: s.previousMean,
        previousMeanPoints: s.previousMeanPoints,
        attendance: att
          ? { ...att, days: att.present + att.absent + att.late + att.excused }
          : null,
        classTeacherComment: remarks?.classTeacherComment ?? '',
        principalComment: remarks?.principalComment ?? '',
        competencies: traits.competency ? (remarks?.competencies ?? {}) : {},
        feeBalance: input.fees ? (input.fees.get(s.studentId) ?? 0) : null,
      };
    });
}

// ── Comment bank ───────────────────────────────────────────────────────────

export interface BankEntry {
  kind: CommentKind;
  band: string | null;
  text: string;
}

/** Spread picks across a class instead of giving every student the same line. */
function seedOf(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h;
}

/**
 * A remark from the bank for a grade: one written for that grade if there is
 * one, else one for any grade. Which of several is stable per student.
 */
export function pickComment(
  bank: BankEntry[],
  kind: CommentKind,
  grade: string | null,
  key: string,
): string | null {
  const ofKind = bank.filter((b) => b.kind === kind);
  const exact = grade ? ofKind.filter((b) => b.band === grade) : [];
  const pool = exact.length ? exact : ofKind.filter((b) => b.band === null);
  if (pool.length === 0) return null;
  return pool[seedOf(key) % pool.length].text;
}

/**
 * Fill a card's blank remarks from the bank. Remarks already written are kept.
 * Returns only what changed, ready to save.
 */
export function fillFromBank(card: ReportCard, bank: BankEntry[], competency: boolean) {
  const subjectComments: Record<string, string> = {};
  for (const s of card.subjects) {
    if (s.comment.trim()) continue;
    const text = pickComment(bank, 'SUBJECT', s.grade, `${card.enrollmentId}:${s.id}`);
    if (text) subjectComments[s.id] = text;
  }
  // The overall grade: the mean grade, or under CBC the level most of the subjects reached.
  const overall = competency ? mostCommon(card.subjects.map((s) => s.grade)) : card.meanGrade;
  const classTeacher = card.classTeacherComment.trim()
    ? null
    : pickComment(bank, 'CLASS_TEACHER', overall, `${card.enrollmentId}:ct`);
  const principal = card.principalComment.trim()
    ? null
    : pickComment(bank, 'PRINCIPAL', overall, `${card.enrollmentId}:p`);
  return { subjectComments, classTeacher, principal };
}

function mostCommon(labels: (string | null)[]): string | null {
  const counts = new Map<string, number>();
  for (const l of labels) if (l) counts.set(l, (counts.get(l) ?? 0) + 1);
  let best: string | null = null;
  for (const [l, n] of counts) if (best === null || n > counts.get(best)!) best = l;
  return best;
}

/**
 * Suggested remarks a school can start from, then edit. KCSE grades share
 * remarks in groups; CBC levels have their own.
 */
export function suggestedComments(): BankEntry[] {
  const groups: { bands: string[]; subject: string[]; classTeacher: string[]; principal: string[] }[] =
    [
      {
        bands: ['A', 'A-', 'EE'],
        subject: [
          'Excellent work. Keep it up.',
          'Outstanding performance. Well done.',
          'A very strong grasp of the subject.',
        ],
        classTeacher: [
          'An excellent term. Keep up the hard work and stay focused.',
          'Outstanding results that reflect real effort. Well done.',
        ],
        principal: ['Excellent performance. Keep it up.', 'Well done. Aim to stay at the top.'],
      },
      {
        bands: ['B+', 'B', 'ME'],
        subject: [
          'Very good work. Aim higher.',
          'Good understanding. Keep improving.',
          'A good result. More practice will lift it further.',
        ],
        classTeacher: [
          'A very good term. With a little more effort the top grades are within reach.',
          'Good, steady work. Keep pushing.',
        ],
        principal: ['Very good. Aim higher next term.', 'Good work. Keep improving.'],
      },
      {
        bands: ['B-', 'C+', 'C'],
        subject: [
          'A fair result. More effort is needed.',
          'Average work. Revise regularly and ask for help.',
          'Can do better with more practice.',
        ],
        classTeacher: [
          'A fair term. Steady revision and more effort will raise these grades.',
          'You can do better. Put in more effort next term.',
        ],
        principal: ['A fair performance. Work harder.', 'More effort is needed to improve.'],
      },
      {
        bands: ['C-', 'D+', 'D', 'AE'],
        subject: [
          'Below average. Work harder and seek help.',
          'More effort and practice are needed.',
          'Needs to revise the basics.',
        ],
        classTeacher: [
          'This term was below expectations. Talk to your teachers and revise consistently.',
          'More commitment is needed. We will support you to improve.',
        ],
        principal: ['Below expectations. Much more effort needed.', 'Work harder next term.'],
      },
      {
        bands: ['D-', 'E', 'BE'],
        subject: [
          'Weak performance. Extra support is needed.',
          'Needs much more effort and close follow-up.',
        ],
        classTeacher: [
          'A difficult term. We will work with you and your parents to improve.',
          'Serious effort and support are needed next term.',
        ],
        principal: ['Weak performance. See your class teacher.', 'Needs urgent improvement.'],
      },
    ];
  const out: BankEntry[] = [];
  for (const g of groups) {
    for (const band of g.bands) {
      for (const text of g.subject) out.push({ kind: 'SUBJECT', band, text });
      for (const text of g.classTeacher) out.push({ kind: 'CLASS_TEACHER', band, text });
      for (const text of g.principal) out.push({ kind: 'PRINCIPAL', band, text });
    }
  }
  return out;
}
