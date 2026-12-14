import { GradingSchemeType } from '@prisma/client';
import { BandRow, bandForPercentage } from '../assessment/grading.util';

/**
 * Exam results analysis: merit lists, subject and stream means, grade
 * distribution and change since the last series, plus item analysis of a
 * paper's questions. Pure functions over plain rows, so the arithmetic is
 * tested without a database.
 *
 * Under a competency scheme (CBC: EE, ME, AE, BE) learners are not ranked and
 * no mean scores are worked out; KNEC reports performance levels only.
 */

export interface Scheme {
  type: GradingSchemeType | null;
  bands: BandRow[];
}

export interface ResultsInput {
  scheme: Scheme;
  subjects: { id: string; code: string; name: string }[];
  classes: { id: string; name: string }[];
  assessments: { id: string; classId: string; subjectId: string; maxScore: number }[];
  students: {
    enrollmentId: string;
    studentId: string;
    classId: string;
    admissionNumber: string;
    name: string;
  }[];
  scores: { assessmentId: string; enrollmentId: string; score: number }[];
  /** Each student's subject percentages in the series compared against, by student id. */
  previous?: Map<string, Map<string, number>>;
  /** Subject teachers, keyed `${classId}:${subjectId}`. */
  teachers?: Map<string, string>;
}

export interface Graded {
  pct: number;
  label: string | null;
  points: number | null;
}

const round = (n: number, places = 1) => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function schemeTraits(scheme: Scheme) {
  const competency = scheme.type === 'COMPETENCY';
  const hasPoints =
    !competency && scheme.bands.length > 0 && scheme.bands.every((b) => b.points != null);
  // Top half of a competency scheme counts as meeting expectations (EE and ME).
  const ordered = [...scheme.bands].sort((a, b) => a.order - b.order);
  const meeting = new Set(ordered.slice(0, Math.ceil(ordered.length / 2)).map((b) => b.label));
  return {
    competency,
    ranked: !competency,
    hasPoints,
    labels: ordered.map((b) => b.label),
    meeting,
  };
}

export function grade(scheme: Scheme, pct: number): Graded {
  const band = bandForPercentage(scheme.bands, pct);
  return { pct: round(pct), label: band?.label ?? null, points: band?.points ?? null };
}

/** KCSE style: the mean grade is the band whose points are the rounded mean points. */
function gradeForPoints(scheme: Scheme, points: number): string | null {
  const target = Math.round(points);
  let best: BandRow | null = null;
  for (const b of scheme.bands) {
    if (b.points == null) continue;
    const d = Math.abs(Number(b.points) - target);
    if (best === null || d < Math.abs(Number(best.points) - target)) best = b;
  }
  return best?.label ?? null;
}

function overallGrade(scheme: Scheme, hasPoints: boolean, pct: number, points: number | null) {
  return hasPoints && points != null ? gradeForPoints(scheme, points) : grade(scheme, pct).label;
}

/** Positions with ties sharing a place: 1, 2, 2, 4. */
export function positions<T>(items: T[], key: (t: T) => number[]): Map<T, number> {
  const sorted = [...items].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    for (let i = 0; i < ka.length; i++) if (kb[i] !== ka[i]) return kb[i] - ka[i];
    return 0;
  });
  const out = new Map<T, number>();
  sorted.forEach((item, i) => {
    const prev = sorted[i - 1];
    const same = prev && key(prev).every((v, j) => v === key(item)[j]);
    out.set(item, same ? out.get(prev)! : i + 1);
  });
  return out;
}

/**
 * Subject percentages per student. Several assessments of one subject (Paper 1
 * and Paper 2) combine as total marks over total possible, as KCSE does.
 */
export function subjectPercentages(input: Pick<ResultsInput, 'assessments' | 'scores'>) {
  const byId = new Map(input.assessments.map((a) => [a.id, a]));
  const sums = new Map<string, Map<string, { got: number; out: number }>>();
  for (const s of input.scores) {
    const a = byId.get(s.assessmentId);
    if (!a || a.maxScore <= 0) continue;
    const forStudent = sums.get(s.enrollmentId) ?? new Map<string, { got: number; out: number }>();
    const t = forStudent.get(a.subjectId) ?? { got: 0, out: 0 };
    t.got += s.score;
    t.out += a.maxScore;
    forStudent.set(a.subjectId, t);
    sums.set(s.enrollmentId, forStudent);
  }
  const result = new Map<string, Map<string, number>>();
  for (const [enrollmentId, subjects] of sums) {
    result.set(
      enrollmentId,
      new Map([...subjects].map(([id, t]) => [id, (t.got / t.out) * 100] as const)),
    );
  }
  return result;
}

export function analyseResults(input: ResultsInput) {
  const { scheme } = input;
  const traits = schemeTraits(scheme);
  const pcts = subjectPercentages(input);
  const className = new Map(input.classes.map((c) => [c.id, c.name]));

  // ── Students ────────────────────────────────────────────────────────────
  const students = input.students
    .filter((s) => (pcts.get(s.enrollmentId)?.size ?? 0) > 0)
    .map((s) => {
      const mine = pcts.get(s.enrollmentId)!;
      const subjects: Record<string, Graded> = {};
      for (const [subjectId, pct] of mine) subjects[subjectId] = grade(scheme, pct);
      const graded = Object.values(subjects);
      const meanPct = mean(graded.map((g) => g.pct))!;
      const meanPoints = traits.hasPoints ? mean(graded.map((g) => g.points ?? 0)) : null;

      const before = input.previous?.get(s.studentId);
      const prevGraded = before ? [...before.values()].map((p) => grade(scheme, p)) : [];
      const prevMean = prevGraded.length ? mean(prevGraded.map((g) => g.pct)) : null;
      const prevPoints =
        traits.hasPoints && prevGraded.length ? mean(prevGraded.map((g) => g.points ?? 0)) : null;

      return {
        enrollmentId: s.enrollmentId,
        studentId: s.studentId,
        admissionNumber: s.admissionNumber,
        name: s.name,
        classId: s.classId,
        className: className.get(s.classId) ?? '',
        subjects,
        subjectCount: graded.length,
        total: traits.ranked ? round(graded.reduce((n, g) => n + g.pct, 0)) : null,
        mean: traits.ranked ? round(meanPct) : null,
        meanPoints: traits.ranked && meanPoints != null ? round(meanPoints, 3) : null,
        meanGrade: traits.ranked
          ? overallGrade(scheme, traits.hasPoints, meanPct, meanPoints)
          : null,
        previousMean: traits.ranked && prevMean != null ? round(prevMean) : null,
        previousMeanPoints: traits.ranked && prevPoints != null ? round(prevPoints, 3) : null,
        change:
          !traits.ranked || prevMean == null
            ? null
            : traits.hasPoints && meanPoints != null && prevPoints != null
              ? round(meanPoints - prevPoints, 3)
              : round(meanPct - prevMean),
        position: null as number | null,
        classPosition: null as number | null,
      };
    });

  if (traits.ranked) {
    const key = (s: (typeof students)[number]) =>
      traits.hasPoints ? [s.meanPoints ?? 0, s.mean ?? 0] : [s.mean ?? 0];
    const overall = positions(students, key);
    students.forEach((s) => (s.position = overall.get(s)!));
    for (const c of input.classes) {
      const mine = students.filter((s) => s.classId === c.id);
      const inClass = positions(mine, key);
      mine.forEach((s) => (s.classPosition = inClass.get(s)!));
    }
    students.sort((a, b) => a.position! - b.position! || a.name.localeCompare(b.name));
  } else {
    students.sort((a, b) => a.className.localeCompare(b.className) || a.name.localeCompare(b.name));
  }

  // ── Subjects ────────────────────────────────────────────────────────────
  const studentClass = new Map(input.students.map((s) => [s.enrollmentId, s.classId]));
  const subjectRows = input.subjects
    .map((subject) => {
      const sat = students.filter((s) => s.subjects[subject.id]);
      const graded = sat.map((s) => s.subjects[subject.id]);
      if (graded.length === 0) return null;
      const meanPct = mean(graded.map((g) => g.pct))!;
      const meanPoints = traits.hasPoints ? mean(graded.map((g) => g.points ?? 0)) : null;
      const prev = sat
        .map((s) => input.previous?.get(s.studentId)?.get(subject.id))
        .filter((p): p is number => p != null)
        .map((p) => grade(scheme, p));
      const prevMean = prev.length ? mean(prev.map((g) => g.pct)) : null;
      const prevPoints =
        traits.hasPoints && prev.length ? mean(prev.map((g) => g.points ?? 0)) : null;
      const top = sat.reduce((a, b) =>
        b.subjects[subject.id].pct > a.subjects[subject.id].pct ? b : a,
      );
      const bottom = sat.reduce((a, b) =>
        b.subjects[subject.id].pct < a.subjects[subject.id].pct ? b : a,
      );
      const classIds = [...new Set(sat.map((s) => studentClass.get(s.enrollmentId)!))];
      const teachers = [
        ...new Set(classIds.map((c) => input.teachers?.get(`${c}:${subject.id}`)).filter(Boolean)),
      ] as string[];
      return {
        subject,
        entries: graded.length,
        mean: traits.ranked ? round(meanPct) : null,
        meanPoints: traits.ranked && meanPoints != null ? round(meanPoints, 3) : null,
        meanGrade: traits.ranked
          ? overallGrade(scheme, traits.hasPoints, meanPct, meanPoints)
          : null,
        previousMean: traits.ranked && prevMean != null ? round(prevMean) : null,
        change:
          !traits.ranked || prevMean == null
            ? null
            : traits.hasPoints && meanPoints != null && prevPoints != null
              ? round(meanPoints - prevPoints, 3)
              : round(meanPct - prevMean),
        distribution: distribution(
          traits.labels,
          graded.map((g) => g.label),
        ),
        meetingShare: traits.competency
          ? round(
              (graded.filter((g) => g.label && traits.meeting.has(g.label)).length /
                graded.length) *
                100,
            )
          : null,
        highest: traits.ranked ? { pct: top.subjects[subject.id].pct, name: top.name } : null,
        lowest: traits.ranked ? { pct: bottom.subjects[subject.id].pct, name: bottom.name } : null,
        teachers,
        rank: null as number | null,
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);
  if (traits.ranked) {
    const ranks = positions(subjectRows, (r) =>
      traits.hasPoints ? [r.meanPoints ?? 0, r.mean ?? 0] : [r.mean ?? 0],
    );
    subjectRows.forEach((r) => (r.rank = ranks.get(r)!));
    subjectRows.sort((a, b) => a.rank! - b.rank!);
  }

  // ── Classes (streams) ───────────────────────────────────────────────────
  const classRows = input.classes
    .map((c) => {
      const mine = students.filter((s) => s.classId === c.id);
      if (mine.length === 0) return null;
      const subjectMeans: Record<string, number | null> = {};
      for (const subject of subjectRows) {
        const vals = mine.map((s) => s.subjects[subject.subject.id]?.pct).filter((v) => v != null);
        subjectMeans[subject.subject.id] = traits.ranked && vals.length ? round(mean(vals)!) : null;
      }
      const levels = mine.flatMap((s) => Object.values(s.subjects).map((g) => g.label));
      const meanPct = traits.ranked ? mean(mine.map((s) => s.mean!)) : null;
      const meanPoints = traits.hasPoints ? mean(mine.map((s) => s.meanPoints!)) : null;
      return {
        classId: c.id,
        name: c.name,
        entries: mine.length,
        mean: meanPct == null ? null : round(meanPct),
        meanPoints: meanPoints == null ? null : round(meanPoints, 3),
        meanGrade:
          meanPct == null ? null : overallGrade(scheme, traits.hasPoints, meanPct, meanPoints),
        meetingShare: traits.competency
          ? round((levels.filter((l) => l && traits.meeting.has(l)).length / levels.length) * 100)
          : null,
        subjectMeans,
        rank: null as number | null,
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);
  if (traits.ranked) {
    const ranks = positions(classRows, (r) =>
      traits.hasPoints ? [r.meanPoints ?? 0, r.mean ?? 0] : [r.mean ?? 0],
    );
    classRows.forEach((r) => (r.rank = ranks.get(r)!));
    classRows.sort((a, b) => a.rank! - b.rank!);
  }

  // ── Overall ─────────────────────────────────────────────────────────────
  const meanPct = traits.ranked ? mean(students.map((s) => s.mean!)) : null;
  const meanPoints = traits.hasPoints ? mean(students.map((s) => s.meanPoints!)) : null;
  const withPrev = students.filter((s) => s.previousMean != null);
  const prevMean = mean(withPrev.map((s) => s.previousMean!));
  const prevPoints = traits.hasPoints ? mean(withPrev.map((s) => s.previousMeanPoints ?? 0)) : null;
  const overall = {
    entries: students.length,
    mean: meanPct == null ? null : round(meanPct),
    meanPoints: meanPoints == null ? null : round(meanPoints, 3),
    meanGrade: meanPct == null ? null : overallGrade(scheme, traits.hasPoints, meanPct, meanPoints),
    previousMean: traits.ranked && prevMean != null ? round(prevMean) : null,
    previousMeanPoints: prevPoints == null || !withPrev.length ? null : round(prevPoints, 3),
    // Mean grades of the students, or every subject level under a competency scheme.
    distribution: traits.ranked
      ? distribution(
          traits.labels,
          students.map((s) => s.meanGrade),
        )
      : distribution(
          traits.labels,
          students.flatMap((s) => Object.values(s.subjects).map((g) => g.label)),
        ),
    meetingShare: traits.competency
      ? (() => {
          const levels = students.flatMap((s) => Object.values(s.subjects).map((g) => g.label));
          return levels.length
            ? round((levels.filter((l) => l && traits.meeting.has(l)).length / levels.length) * 100)
            : null;
        })()
      : null,
  };

  return {
    scheme: {
      type: scheme.type,
      competency: traits.competency,
      ranked: traits.ranked,
      hasPoints: traits.hasPoints,
      labels: traits.labels,
    },
    overall,
    subjects: subjectRows,
    classes: classRows,
    students,
  };
}

function distribution(labels: string[], values: (string | null)[]) {
  const counts = new Map(labels.map((l) => [l, 0]));
  for (const v of values) if (v != null && counts.has(v)) counts.set(v, counts.get(v)! + 1);
  return labels.map((label) => ({ label, count: counts.get(label)! }));
}

export type ResultsAnalysis = ReturnType<typeof analyseResults>;

// ── Item analysis ──────────────────────────────────────────────────────────

export interface ItemInput {
  questions: { id: string; number: number; marks: number }[];
  /** Each student's marks by question id; a missing mark counts as 0. */
  students: Map<string, number>[];
}

/** Fewer candidates than this and the upper and lower groups are too small to compare. */
export const MIN_FOR_DISCRIMINATION = 10;

/**
 * Facility (mean mark as a share of the marks) and discrimination (how much
 * better the top 27% did than the bottom 27%, as a share of the marks) for each
 * question, and Cronbach's alpha for the paper as a whole.
 */
export function itemAnalysis({ questions, students }: ItemInput) {
  const n = students.length;
  const totals = students.map((s) => questions.reduce((t, q) => t + (s.get(q.id) ?? 0), 0));
  const order = totals.map((t, i) => ({ t, i })).sort((a, b) => b.t - a.t);
  const groupSize = Math.max(1, Math.round(n * 0.27));
  const upper = order.slice(0, groupSize).map((o) => students[o.i]);
  const lower = order.slice(-groupSize).map((o) => students[o.i]);

  const items = questions.map((q) => {
    const marks = students.map((s) => s.get(q.id) ?? 0);
    const avg = mean(marks) ?? 0;
    const facility = q.marks > 0 && n > 0 ? avg / q.marks : null;
    const discrimination =
      n >= MIN_FOR_DISCRIMINATION && q.marks > 0
        ? ((mean(upper.map((s) => s.get(q.id) ?? 0)) ?? 0) -
            (mean(lower.map((s) => s.get(q.id) ?? 0)) ?? 0)) /
          q.marks
        : null;
    const flags: ('hard' | 'easy' | 'weak' | 'negative')[] = [];
    if (facility != null && facility < 0.3) flags.push('hard');
    if (facility != null && facility > 0.9) flags.push('easy');
    if (discrimination != null && discrimination < 0) flags.push('negative');
    else if (discrimination != null && discrimination < 0.2) flags.push('weak');
    return {
      questionId: q.id,
      number: q.number,
      marks: q.marks,
      attempted: students.filter((s) => s.has(q.id)).length,
      mean: round(avg, 2),
      facility: facility == null ? null : round(facility, 2),
      discrimination: discrimination == null ? null : round(discrimination, 2),
      fullMarks: students.filter((s) => (s.get(q.id) ?? 0) >= q.marks).length,
      zero: students.filter((s) => (s.get(q.id) ?? 0) === 0).length,
      flags,
    };
  });

  const variance = (xs: number[]) => {
    const m = mean(xs) ?? 0;
    return xs.length ? xs.reduce((a, x) => a + (x - m) ** 2, 0) / xs.length : 0;
  };
  const k = questions.length;
  const totalVar = variance(totals);
  const alpha =
    k >= 2 && n >= 5 && totalVar > 0
      ? (k / (k - 1)) *
        (1 -
          questions.reduce((a, q) => a + variance(students.map((s) => s.get(q.id) ?? 0)), 0) /
            totalVar)
      : null;
  const outOf = questions.reduce((t, q) => t + q.marks, 0);

  return {
    candidates: n,
    outOf,
    meanTotal: n ? round(mean(totals)!, 1) : null,
    highest: n ? Math.max(...totals) : null,
    lowest: n ? Math.min(...totals) : null,
    reliability: alpha == null ? null : round(alpha, 2),
    items,
  };
}
