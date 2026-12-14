import { studentPassword } from '../learn/student-logins.service';
import {
  accepted,
  autoMark,
  buildLayout,
  cleanAnswer,
  correctAnswer,
  PaperQuestion,
  studentContent,
} from './online-marking';

const mcq: PaperQuestion = {
  questionId: 'q1',
  sectionId: 'A',
  type: 'MULTIPLE_CHOICE',
  marks: 2,
  content: {
    stem: 'Capital of Kenya?',
    options: [
      { text: 'Mombasa', correct: false },
      { text: 'Nairobi', correct: true },
      { text: 'Kisumu', correct: false },
    ],
    explanation: 'Nairobi has been the capital since 1907.',
  },
};
const tf: PaperQuestion = {
  questionId: 'q2',
  sectionId: 'A',
  type: 'TRUE_FALSE',
  marks: 1,
  content: { stem: 'Water boils at 100°C at sea level.', answer: true },
};
const fill: PaperQuestion = {
  questionId: 'q3',
  sectionId: 'B',
  type: 'FILL_BLANK',
  marks: 4,
  content: {
    stem: 'The ___ is the largest lake; ___ is its country.',
    answers: ['Victoria', 'Kenya | Uganda | Tanzania'],
  },
};
const match: PaperQuestion = {
  questionId: 'q4',
  sectionId: 'B',
  type: 'MATCHING',
  marks: 3,
  content: {
    stem: 'Match the animal to its young.',
    pairs: [
      { left: 'Cow', right: 'Calf' },
      { left: 'Goat', right: 'Kid' },
      { left: 'Hen', right: 'Chick' },
    ],
  },
};
const essay: PaperQuestion = {
  questionId: 'q5',
  sectionId: 'C',
  type: 'ESSAY',
  marks: 10,
  content: {
    stem: 'Describe the water cycle.',
    answer: 'Evaporation, condensation, precipitation',
    lines: 20,
  },
};
const structured: PaperQuestion = {
  questionId: 'q6',
  sectionId: 'C',
  type: 'STRUCTURED',
  marks: 5,
  content: {
    stem: 'Plants',
    parts: [
      { text: 'Name a part of a plant', marks: 1, answer: 'leaf', lines: 1 },
      {
        text: 'Photosynthesis',
        marks: 4,
        answer: '',
        lines: 0,
        parts: [
          { text: 'Define it', marks: 2, answer: 'making food', lines: 2 },
          { text: 'Where does it happen?', marks: 2, answer: 'leaves', lines: 1 },
        ],
      },
    ],
  },
};
const paper = [mcq, tf, fill, match, essay, structured];

/** A fixed "random" source so shuffles are repeatable. */
const reverse = (n: number) => n - 1;

describe('online test marking', () => {
  it('marks multiple choice and true/false on the option as written', () => {
    expect(autoMark(mcq, 1)).toBe(2);
    expect(autoMark(mcq, 0)).toBe(0);
    expect(autoMark(tf, true)).toBe(1);
    expect(autoMark(tf, false)).toBe(0);
  });

  it('gives an unanswered objective question 0 and leaves written answers to a teacher', () => {
    expect(autoMark(mcq, null)).toBe(0);
    expect(autoMark(essay, 'Water evaporates…')).toBeNull();
    expect(autoMark(structured, { a: 'leaf' })).toBeNull();
  });

  it('shares fill-in marks between blanks, ignoring case, spaces and a final full stop, with alternatives', () => {
    expect(autoMark(fill, ['  victoria ', 'Uganda.'])).toBe(4);
    expect(autoMark(fill, ['Victoria', 'Rwanda'])).toBe(2);
    expect(autoMark(fill, ['', null])).toBe(0);
    expect(accepted('Nairobi; NBI')).toEqual(['nairobi', 'nbi']);
  });

  it('shares matching marks between pairs', () => {
    expect(autoMark(match, [0, 1, 2])).toBe(3);
    expect(autoMark(match, [0, 2, 1])).toBe(1);
  });

  it('checks the shape of answers', () => {
    expect(cleanAnswer(mcq, 2)).toBe(2);
    expect(() => cleanAnswer(mcq, 3)).toThrow('Choose one of the options');
    expect(() => cleanAnswer(tf, 'yes')).toThrow();
    expect(cleanAnswer(fill, ['', ' '])).toBeNull();
    expect(() => cleanAnswer(fill, ['a', 'b', 'c'])).toThrow('One answer per blank');
    expect(() => cleanAnswer(match, [5])).toThrow();
    expect(cleanAnswer(essay, '   ')).toBeNull();
    expect(cleanAnswer(structured, { a: 'leaf', 'b.ii': 'leaves', 'b.i': '' })).toEqual({
      a: 'leaf',
      'b.ii': 'leaves',
    });
    expect(() => cleanAnswer(structured, { b: 'whole part' })).toThrow(
      'That part is not on this question',
    );
    expect(() => cleanAnswer(essay, 'x'.repeat(10_001))).toThrow('too long');
  });

  it('never shows the student the answer', () => {
    const layout = buildLayout(paper, { shuffleQuestions: false, shuffleOptions: false });
    const shown = JSON.stringify(paper.map((q, i) => studentContent(q, layout[i])));
    expect(shown).not.toContain('correct');
    expect(shown).not.toContain('explanation');
    expect(shown).not.toContain('Evaporation, condensation');
    expect(shown).not.toContain('Victoria');
    expect(shown).not.toContain('making food');
    // Matching shows both columns but not which goes with which.
    const m = studentContent(match, layout[3]) as {
      lefts: string[];
      rights: { index: number; text: string }[];
    };
    expect(m.lefts).toEqual(['Cow', 'Goat', 'Hen']);
    expect(m.rights.map((r) => r.text).sort()).toEqual(['Calf', 'Chick', 'Kid']);
  });

  it('keeps sections in order and shuffles within them', () => {
    const layout = buildLayout(paper, { shuffleQuestions: true, shuffleOptions: true }, reverse);
    const ids = layout.map((e) => e.questionId);
    expect(ids.slice(0, 2).sort()).toEqual(['q1', 'q2']);
    expect(ids.slice(2, 4).sort()).toEqual(['q3', 'q4']);
    expect(ids.slice(4).sort()).toEqual(['q5', 'q6']);
    const mcqEntry = layout.find((e) => e.questionId === 'q1')!;
    expect(mcqEntry.options?.slice().sort()).toEqual([0, 1, 2]);
    // Options keep their written index, so a shuffled choice still marks right.
    const shownOptions = studentContent(mcq, mcqEntry) as {
      options: { index: number; text: string }[];
    };
    const nairobi = shownOptions.options.find((o) => o.text === 'Nairobi')!;
    expect(autoMark(mcq, nairobi.index)).toBe(2);
  });

  it('gives structured parts stable keys', () => {
    const layout = buildLayout([structured], { shuffleQuestions: false, shuffleOptions: false });
    const shown = studentContent(structured, layout[0]) as {
      parts: { key: string; parts?: { key: string }[] }[];
    };
    expect(shown.parts.map((p) => p.key)).toEqual(['a', 'b']);
    expect(shown.parts[1].parts?.map((p) => p.key)).toEqual(['b.i', 'b.ii']);
  });

  it('gives the answer key for objective questions only', () => {
    expect(correctAnswer(mcq)).toBe(1);
    expect(correctAnswer(tf)).toBe(true);
    expect(correctAnswer(match)).toEqual([0, 1, 2]);
    expect(correctAnswer(essay)).toBeNull();
  });

  it('makes student passwords of three words and two digits', () => {
    const pw = studentPassword();
    expect(pw).toMatch(/^[a-z]+-[a-z]+-[a-z]+-\d{2}$/);
    expect(new Set(Array.from({ length: 50 }, () => studentPassword())).size).toBeGreaterThan(45);
  });
});
