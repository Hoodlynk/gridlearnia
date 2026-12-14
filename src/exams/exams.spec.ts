import { writeFileSync } from 'node:fs';
import { checkQuestion } from './question-content';
import { layoutPaper, LayoutItem, pickQuestions, seededRandom } from './paper-layout';
import { renderPaperPdf } from './paper-pdf';

describe('question content', () => {
  it('needs exactly one correct choice', () => {
    expect(() =>
      checkQuestion('MULTIPLE_CHOICE', { stem: 'Q', options: [{ text: 'a' }, { text: 'b' }] }, 1),
    ).toThrow('exactly one');
    const ok = checkQuestion(
      'MULTIPLE_CHOICE',
      { stem: ' 2 + 2 ', options: [{ text: '4', correct: true }, { text: '5' }] },
      1,
    );
    expect(ok.content).toEqual({
      stem: '2 + 2',
      options: [
        { text: '4', correct: true },
        { text: '5', correct: false },
      ],
    });
  });

  it('adds up structured parts, including (i) (ii)', () => {
    const q = checkQuestion(
      'STRUCTURED',
      {
        stem: 'A farmer has 120 goats.',
        parts: [
          { text: 'How many are left after selling 30?', marks: 2, answer: '90' },
          {
            text: 'He buys more.',
            parts: [
              { text: 'i', marks: 1.5 },
              { text: 'ii', marks: 3 },
            ],
          },
        ],
      },
      99,
    );
    expect(q.marks).toBe(6.5);
  });

  it('matches blanks to answers', () => {
    expect(() => checkQuestion('FILL_BLANK', { stem: 'No blanks here', answers: [] }, 1)).toThrow(
      'three underscores',
    );
    expect(() =>
      checkQuestion(
        'FILL_BLANK',
        { stem: 'The ___ of Kenya is ___', answers: [{ text: 'capital' }] },
        2,
      ),
    ).toThrow('Add at least 2');
  });

  it('refuses zero marks and unknown diagrams', () => {
    expect(() => checkQuestion('ESSAY', { stem: 'Discuss.' }, 0)).toThrow(
      'Marks must be more than 0',
    );
    expect(() => checkQuestion('ESSAY', { stem: 'Discuss.', imageId: '../etc' }, 5)).toThrow(
      'Unknown diagram',
    );
  });
});

describe('blueprint picker', () => {
  const bank = Array.from({ length: 30 }, (_, i) => ({
    id: `q${i}`,
    marks: (i % 4) + 1,
    difficulty: (['EASY', 'MEDIUM', 'HARD'] as const)[i % 3],
  }));

  it('reaches the target marks without going over', () => {
    const picked = pickQuestions(bank, 40, { EASY: 30, MEDIUM: 50, HARD: 20 }, seededRandom('x'));
    expect(picked.marks).toBe(40);
    const total = picked.ids.reduce((sum, id) => sum + bank.find((q) => q.id === id)!.marks, 0);
    expect(total).toBe(40);
    expect(new Set(picked.ids).size).toBe(picked.ids.length);
  });

  it('reports a shortfall when the bank is too small', () => {
    expect(pickQuestions(bank.slice(0, 3), 40, undefined, seededRandom('x')).marks).toBe(6);
  });
});

describe('versions', () => {
  const items: LayoutItem[] = Array.from({ length: 6 }, (_, i) => ({
    questionId: `q${i}`,
    sectionId: i < 3 ? 'A' : 'B',
    marks: 1,
    type: 'MULTIPLE_CHOICE',
    content: {
      stem: `Q${i}`,
      options: ['a', 'b', 'c', 'd'].map((t, j) => ({ text: t, correct: j === 0 })),
    },
  }));
  const sections = [
    { id: 'A', title: 'Section A' },
    { id: 'B', title: 'Section B' },
  ];

  it('keeps the order in version A and numbers straight through', () => {
    const a = layoutPaper('p1', sections, items, 'A');
    expect(a.flatMap((s) => s.questions.map((q) => `${q.number}:${q.questionId}`))).toEqual([
      '1:q0',
      '2:q1',
      '3:q2',
      '4:q3',
      '5:q4',
      '6:q5',
    ]);
  });

  it('shuffles within sections the same way every time', () => {
    const b1 = layoutPaper('p1', sections, items, 'B');
    const b2 = layoutPaper('p1', sections, items, 'B');
    expect(b1).toEqual(b2);
    expect(b1[0].questions.map((q) => q.questionId).sort()).toEqual(['q0', 'q1', 'q2']);
    expect(b1[1].questions.map((q) => q.number)).toEqual([4, 5, 6]);
  });
});

describe('paper PDF', () => {
  it('renders a paper and its marking scheme', async () => {
    const parts = (n: number) => ({
      text: `Part text ${n}`,
      marks: 2,
      answer: `Answer ${n}`,
      lines: 2,
    });
    const items: LayoutItem[] = [
      {
        questionId: 'm1',
        sectionId: 'A',
        marks: 1,
        type: 'MULTIPLE_CHOICE',
        content: {
          stem: 'Which of these is a prime number?',
          options: [
            { text: '9', correct: false },
            { text: '11', correct: true },
            { text: '15', correct: false },
            { text: '21', correct: false },
          ],
        },
      },
      {
        questionId: 't1',
        sectionId: 'A',
        marks: 1,
        type: 'TRUE_FALSE',
        content: { stem: 'The sum of angles in a triangle is 180 degrees.', answer: true },
      },
      {
        questionId: 'f1',
        sectionId: 'A',
        marks: 2,
        type: 'FILL_BLANK',
        content: {
          stem: 'The capital city of Kenya is ___ and its largest port is ___.',
          answers: ['Nairobi', 'Mombasa'],
        },
      },
      {
        questionId: 's1',
        sectionId: 'A',
        marks: 3,
        type: 'SHORT_ANSWER',
        content: {
          stem: 'Work out 3/4 + 2/3, giving your answer as a mixed number.',
          answer: '1 5/12',
          lines: 4,
        },
      },
      {
        questionId: 'x1',
        sectionId: 'B',
        marks: 9,
        type: 'STRUCTURED',
        content: {
          stem: 'A shopkeeper bought 40 bags of maize at Ksh 2,500 each.',
          parts: [
            parts(1),
            {
              text: 'He sold them all.',
              marks: 5,
              answer: '',
              lines: 0,
              parts: [
                {
                  text: 'Find the total selling price at Ksh 3,000 a bag.',
                  marks: 2,
                  answer: 'Ksh 120,000',
                  lines: 2,
                },
                { text: 'Find his profit as a percentage.', marks: 3, answer: '20%', lines: 3 },
              ],
            },
            parts(3),
          ],
        },
      },
      {
        questionId: 'k1',
        sectionId: 'B',
        marks: 4,
        type: 'MATCHING',
        content: {
          stem: 'Match each organ with its function.',
          pairs: [
            { left: 'Heart', right: 'Pumps blood' },
            { left: 'Lungs', right: 'Gas exchange' },
            { left: 'Kidney', right: 'Filters blood' },
            { left: 'Stomach', right: 'Digests food' },
          ],
        },
      },
      {
        questionId: 'e1',
        sectionId: 'B',
        marks: 10,
        type: 'ESSAY',
        content: {
          stem: 'Explain five ways in which a school can conserve water.',
          answer:
            'Harvest rainwater; fix leaking taps; reuse water for gardens; educate learners; meter usage.',
          lines: 12,
        },
      },
    ];
    const sections = [
      { id: 'A', title: 'Section A', instructions: 'Answer all the questions in this section.' },
      {
        id: 'B',
        title: 'Section B',
        instructions: 'Answer all the questions in the spaces provided.',
      },
    ];
    for (const kind of ['paper', 'scheme'] as const) {
      const pdf = await renderPaperPdf({
        schoolName: 'Riverside Academy',
        logo: null,
        title: 'End of Term 1 Examination 2026',
        subject: 'Mathematics',
        level: 'Grade 7',
        paperCode: '121/1',
        durationMinutes: 90,
        instructions: [
          'Write your name, admission number and class in the spaces provided above.',
          'Answer all the questions in the spaces provided.',
        ],
        sections: layoutPaper('demo', sections, items, 'B'),
        images: new Map(),
        kind,
        version: 'B',
        showVersion: true,
      });
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      if (process.env.PAPER_PDF_OUT) writeFileSync(`${process.env.PAPER_PDF_OUT}/${kind}.pdf`, pdf);
    }
  });
});
