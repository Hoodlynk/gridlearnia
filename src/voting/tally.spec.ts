import { tallyQuestion, TallyQuestion } from './tally';

const q = (over: Partial<TallyQuestion> = {}): TallyQuestion => ({
  id: 'q',
  method: 'SINGLE',
  maxChoices: 1,
  passRule: 'SIMPLE_MAJORITY',
  choices: [
    { id: 'a', code: null },
    { id: 'b', code: null },
    { id: 'c', code: null },
  ],
  ...over,
});
const ballots = (...picks: string[][]) => picks.map((choiceIds) => ({ choiceIds }));

describe('tallyQuestion', () => {
  it('elects the most votes, and counts blanks and turnout', () => {
    const r = tallyQuestion(q(), ballots(['a'], ['a'], ['b'], []), 10, null);
    expect(r.winners).toEqual(['a']);
    expect(r.tied).toEqual([]);
    expect(r).toMatchObject({ ballots: 4, blank: 1, turnoutPercent: 40, quorumMet: true });
    expect(r.choices.find((c) => c.choiceId === 'a')).toEqual({
      choiceId: 'a',
      votes: 2,
      percent: 66.7,
    });
  });

  it('does not elect anyone level for the last seat', () => {
    expect(tallyQuestion(q(), ballots(['a'], ['b']), 2, null)).toMatchObject({
      winners: [],
      tied: ['a', 'b'],
    });
    const two = q({ method: 'MULTIPLE', maxChoices: 2 });
    expect(tallyQuestion(two, ballots(['a', 'b'], ['a', 'c'], ['a']), 3, null)).toMatchObject({
      winners: ['a'],
      tied: ['b', 'c'],
    });
    expect(tallyQuestion(two, ballots(['a', 'b'], ['a', 'b'], ['c']), 3, null)).toMatchObject({
      winners: ['a', 'b'],
      tied: [],
    });
  });

  it('ignores unknown and repeated choices', () => {
    const r = tallyQuestion(q(), ballots(['a', 'a', 'zzz']), 1, null);
    expect(r.choices[0].votes).toBe(1);
    expect(r.blank).toBe(0);
  });

  it('passes or fails a motion by its rule, and only with a quorum', () => {
    const motion = (passRule: 'SIMPLE_MAJORITY' | 'TWO_THIRDS') =>
      q({
        method: 'YES_NO',
        passRule,
        choices: [
          { id: 'y', code: 'YES' },
          { id: 'n', code: 'NO' },
          { id: 'x', code: 'ABSTAIN' },
        ],
      });
    const cast = ballots(['y'], ['y'], ['y'], ['n'], ['n'], ['x']);
    expect(tallyQuestion(motion('SIMPLE_MAJORITY'), cast, 6, null).outcome).toBe('passed');
    // 3 for, 2 against: under two thirds of those voting for or against.
    expect(tallyQuestion(motion('TWO_THIRDS'), cast, 6, null).outcome).toBe('failed');
    expect(tallyQuestion(motion('TWO_THIRDS'), ballots(['y'], ['y'], ['n']), 3, null).outcome).toBe(
      'passed',
    );
    const short = tallyQuestion(motion('SIMPLE_MAJORITY'), cast, 20, 50);
    expect(short).toMatchObject({ quorumMet: false, outcome: 'failed' });
  });
});
