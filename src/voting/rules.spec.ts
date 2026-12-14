import {
  checkAnswers,
  makeReceipt,
  normaliseReceipt,
  organiserSeesResults,
  planQuestions,
  statusOf,
  voterSeesResults,
} from './rules';

describe('vote rules', () => {
  it('gives every motion question For, Against and Abstain', () => {
    const [q] = planQuestions('MOTION', [{ title: ' Adopt the budget ', choices: [] }]);
    expect(q).toMatchObject({ title: 'Adopt the budget', method: 'YES_NO', maxChoices: 1 });
    expect(q.choices.map((c) => c.code)).toEqual(['YES', 'NO', 'ABSTAIN']);
  });

  it('holds elections to real candidates', () => {
    expect(() =>
      planQuestions('ELECTION', [{ title: 'Head girl', choices: [{ label: 'Amina' }] }]),
    ).toThrow('needs at least two candidates');
    expect(() => planQuestions('ELECTION', [{ title: 'Head girl', method: 'YES_NO' }])).toThrow(
      'lists candidates',
    );
    expect(() =>
      planQuestions('POLL', [{ title: 'Trip', choices: [{ label: 'Zoo' }, { label: 'zoo ' }] }]),
    ).toThrow('same name');
    expect(() =>
      planQuestions('ELECTION', [
        {
          title: 'Prefects',
          method: 'MULTIPLE',
          maxChoices: 4,
          choices: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
        },
      ]),
    ).toThrow('between 2 and 3');
    const [q] = planQuestions('ELECTION', [
      {
        title: 'Prefects',
        method: 'MULTIPLE',
        maxChoices: 2,
        choices: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
      },
    ]);
    expect(q.maxChoices).toBe(2);
    expect(q.choices.map((c) => c.position)).toEqual([0, 1, 2]);
  });

  it('works out where a vote is', () => {
    const v = {
      publishedAt: new Date('2026-12-01'),
      opensAt: new Date('2026-12-10'),
      closesAt: new Date('2026-12-12'),
      closedAt: null,
    };
    expect(statusOf({ ...v, publishedAt: null }, new Date('2026-12-11'))).toBe('draft');
    expect(statusOf(v, new Date('2026-12-09'))).toBe('upcoming');
    expect(statusOf(v, new Date('2026-12-11'))).toBe('open');
    expect(statusOf(v, new Date('2026-12-12'))).toBe('closed');
    expect(statusOf({ ...v, closedAt: new Date('2026-12-11') }, new Date('2026-12-11'))).toBe(
      'closed',
    );
  });

  it('keeps the count back until the release says', () => {
    const after = { release: 'AFTER_CLOSE' as const, resultsPublishedAt: null };
    expect(voterSeesResults(after, 'open', true)).toBe(false);
    expect(voterSeesResults(after, 'closed', false)).toBe(true);
    const live = { release: 'IMMEDIATE' as const, resultsPublishedAt: null };
    expect(voterSeesResults(live, 'open', false)).toBe(false);
    expect(voterSeesResults(live, 'open', true)).toBe(true);
    const manual = { release: 'MANUAL' as const, resultsPublishedAt: null };
    expect(voterSeesResults(manual, 'closed', true)).toBe(false);
    expect(voterSeesResults({ ...manual, resultsPublishedAt: new Date() }, 'closed', true)).toBe(
      true,
    );
    expect(organiserSeesResults(after, 'open')).toBe(false);
    expect(organiserSeesResults(manual, 'closed')).toBe(true);
    expect(organiserSeesResults(live, 'open')).toBe(true);
  });

  it('checks a ballot and records skipped questions as blank', () => {
    const qs = [
      { id: 'q1', method: 'SINGLE' as const, maxChoices: 1, choices: [{ id: 'a' }, { id: 'b' }] },
      {
        id: 'q2',
        method: 'MULTIPLE' as const,
        maxChoices: 2,
        choices: [{ id: 'c' }, { id: 'd' }, { id: 'e' }],
      },
      { id: 'q3', method: 'SINGLE' as const, maxChoices: 1, choices: [{ id: 'f' }, { id: 'g' }] },
    ];
    expect(
      checkAnswers(qs, ['q1', 'q2'], [{ questionId: 'q2', choiceIds: ['c', 'e', 'c'] }]),
    ).toEqual([
      { questionId: 'q1', choiceIds: [] },
      { questionId: 'q2', choiceIds: ['c', 'e'] },
    ]);
    expect(() => checkAnswers(qs, ['q1', 'q2'], [{ questionId: 'q3', choiceIds: ['f'] }])).toThrow(
      'not on your ballot',
    );
    expect(() => checkAnswers(qs, ['q1'], [{ questionId: 'q1', choiceIds: ['a', 'b'] }])).toThrow(
      'Pick one choice',
    );
    expect(() => checkAnswers(qs, ['q1'], [{ questionId: 'q1', choiceIds: ['f'] }])).toThrow(
      'A choice is not on your ballot',
    );
  });

  it('makes receipts that survive being read aloud', () => {
    const r = makeReceipt();
    expect(r).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(normaliseReceipt(r.toLowerCase().replace('-', ' '))).toBe(r);
    expect(normaliseReceipt('K7QX-M3P0')).toBeNull();
  });
});
