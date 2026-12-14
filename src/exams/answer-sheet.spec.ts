import { QuestionType } from '@prisma/client';
import {
  BUBBLE,
  buildSheet,
  marksFromSheet,
  markerCentres,
  PAGE,
  parseSheetCode,
  sheetCode,
} from './answer-sheet';
import { renderAnswerSheetsPdf } from './answer-sheet-pdf';
import { PaperQuestion } from './online-marking';
import { layoutPaper } from './paper-layout';

const q = (id: string, type: QuestionType, marks: number, content: object): PaperQuestion =>
  ({ questionId: id, sectionId: 'S', type, marks, content }) as unknown as PaperQuestion;

const questions: PaperQuestion[] = [
  q('mcq', 'MULTIPLE_CHOICE', 2, {
    stem: 'Pick',
    options: [
      { text: 'w', correct: false },
      { text: 'x', correct: true },
      { text: 'y', correct: false },
      { text: 'z', correct: false },
    ],
  }),
  q('tf', 'TRUE_FALSE', 1, { stem: 'True?', answer: false }),
  q('match', 'MATCHING', 3, {
    stem: 'Match',
    pairs: [
      { left: 'a', right: 'A' },
      { left: 'b', right: 'B' },
      { left: 'c', right: 'C' },
    ],
  }),
  q('short', 'SHORT_ANSWER', 3.5, { stem: 'Say', answer: 'x', lines: 2 }),
  q('essay', 'ESSAY', 20, { stem: 'Write', answer: 'x', lines: 10 }),
];
const sections = [{ id: 'S', title: 'A' }];

describe('answer sheet', () => {
  it('round-trips the QR code and refuses anything else', () => {
    const a = '3f2b8c1e-0d4a-4c8e-9b1f-2a7c5d9e0f11';
    const e = '00000000-0000-4000-8000-0000000000ab';
    const code = sheetCode(a, e, 'C', 2);
    expect(code.length).toBeLessThan(62);
    expect(parseSheetCode(code)).toEqual({
      assessmentId: a,
      enrollmentId: e,
      version: 'C',
      page: 2,
    });
    expect(parseSheetCode('GL1.nope')).toBeNull();
    expect(parseSheetCode(`${code}x`)).toBeNull();
  });

  it('lays every bubble inside the page, clear of the corner markers, without overlaps', () => {
    const many = Array.from({ length: 120 }, (_, i) =>
      q(`m${i}`, 'MULTIPLE_CHOICE', 1, {
        stem: 's',
        options: [0, 1, 2, 3, 4].map((k) => ({ text: String(k), correct: k === 0 })),
      }),
    );
    const { layout } = buildSheet(layoutPaper('p', sections, many, 'B'), 'B');
    expect(layout.pages.length).toBeGreaterThan(1);
    const all = layout.pages.flatMap((p) =>
      p.rows.flatMap((r) => r.bubbles.map((b) => ({ ...b, page: p.page }))),
    );
    for (const b of all) {
      expect(b.x - BUBBLE.radius).toBeGreaterThan(0);
      expect(b.x + BUBBLE.radius).toBeLessThan(PAGE.width);
      expect(b.y + BUBBLE.radius).toBeLessThan(PAGE.height - 50);
      for (const [mx, my] of markerCentres()) {
        expect(Math.hypot(b.x - mx, b.y - my)).toBeGreaterThan(30);
      }
    }
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++)
        if (all[i].page === all[j].page)
          expect(Math.hypot(all[i].x - all[j].x, all[i].y - all[j].y)).toBeGreaterThan(
            BUBBLE.radius * 2,
          );
  });

  it('marks objective answers against the key, in any version, and reads teacher marks', () => {
    for (const version of ['A', 'B', 'C', 'D'] as const) {
      const placed = layoutPaper('paper-1', sections, questions, version);
      const { layout, meanings } = buildSheet(placed, version);
      const rows = layout.pages.flatMap((p) => p.rows);
      const rowOf = (id: string) => rows.find((r) => r.id === id)!;

      // Find the printed position of the right answers in this version.
      const mcq = placed[0].questions.find((x) => x.questionId === 'mcq')!;
      const rightMcq = mcq.options!.findIndex((o) => o.correct);
      const match = placed[0].questions.find((x) => x.questionId === 'match')!;
      const letterOf = (right: string) => match.rightColumn!.indexOf(right);

      const filled: Record<string, number[]> = {
        mcq: [rightMcq],
        tf: [0], // True: wrong
        'match:0': [letterOf('A')],
        'match:1': [letterOf('C')], // wrong
        'match:2': [letterOf('C')],
        'short:units': [3],
        'short:half': [0],
        'essay:tens': [1],
        'essay:units': [4],
      };
      expect(rowOf('short:units').bubbles.map((b) => b.label)).toEqual(['0', '1', '2', '3']);
      const marks = Object.fromEntries(
        marksFromSheet(questions, meanings, filled).map((m) => [m.questionId, m.score]),
      );
      expect(marks).toEqual({ mcq: 2, tf: 0, match: 2, short: 3.5, essay: 14 });
    }
  });

  it('scores blanks and double answers as wrong, and leaves unmarked written answers out', () => {
    const { meanings } = buildSheet(layoutPaper('p', sections, questions, 'A'), 'A');
    const marks = marksFromSheet(questions, meanings, {
      mcq: [0, 1],
      tf: [],
      'match:0': [],
      'short:units': [],
    });
    expect(marks).toEqual([
      { questionId: 'mcq', score: 0 },
      { questionId: 'tf', score: 0 },
      { questionId: 'match', score: 0 },
    ]);
  });

  it('leaves out questions on pages that were not read', () => {
    const { meanings } = buildSheet(layoutPaper('p', sections, questions, 'A'), 'A');
    expect(marksFromSheet(questions, meanings, { tf: [1] })).toEqual([
      { questionId: 'tf', score: 1 },
    ]);
  });

  it('renders a sheet per student and page', async () => {
    const { layout } = buildSheet(layoutPaper('p', sections, questions, 'A'), 'A');
    const pdf = await renderAnswerSheetsPdf({
      schoolName: 'Riverside Academy',
      assessmentId: '3f2b8c1e-0d4a-4c8e-9b1f-2a7c5d9e0f11',
      title: 'Mid-term',
      subject: 'Science',
      className: 'Grade 4 North',
      layout,
      students: [
        {
          enrollmentId: '00000000-0000-4000-8000-0000000000ab',
          name: 'Brian Kamau',
          admissionNumber: 'RHS-0001',
        },
        {
          enrollmentId: '00000000-0000-4000-8000-0000000000ac',
          name: 'Faith Achieng',
          admissionNumber: 'RHS-0002',
        },
      ],
    });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length).toBe(2);
  });
});
