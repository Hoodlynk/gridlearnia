import { openingPosts, resultsPost, ResultQuestion, when } from './news';

const vote = (over = {}) => ({
  kind: 'ELECTION' as const,
  title: 'Student council 2027',
  description: 'Choose the leaders for next year.',
  opensAt: new Date('2026-12-14T05:00:00Z'),
  closesAt: new Date('2026-12-18T13:00:00Z'),
  ...over,
});

const question = (over: Partial<ResultQuestion>): ResultQuestion => ({
  questionId: 'q',
  title: 'Head girl',
  method: 'SINGLE',
  eligible: 10,
  ballots: 8,
  blank: 0,
  turnoutPercent: 80,
  choices: [
    { choiceId: 'a', votes: 5, percent: 62.5 },
    { choiceId: 'b', votes: 3, percent: 37.5 },
  ],
  winners: ['a'],
  tied: [],
  quorumMet: true,
  labels: new Map([
    ['a', { label: 'Wanjiru Mwangi', code: null }],
    ['b', { label: 'Faith Achieng', code: null }],
  ]),
  ...over,
});

describe('vote news', () => {
  it('writes dates in the school’s time zone', () => {
    expect(when(new Date('2026-12-18T13:00:00Z'), 'Africa/Nairobi')).toBe(
      'Friday 18 December, 4:00 pm',
    );
  });

  it('announces the vote when it opens, and reminds a day before it closes', () => {
    const posts = openingPosts(vote(), 'Africa/Nairobi');
    expect(posts.map((p) => p.kind)).toEqual(['vote-open', 'vote-reminder']);
    expect(posts[0]).toMatchObject({
      title: 'Voting is open: Student council 2027',
      publishedAt: new Date('2026-12-14T05:00:00Z'),
    });
    expect(posts[0].body).toContain('Voting closes on Friday 18 December, 4:00 pm.');
    expect(posts[1].publishedAt).toEqual(new Date('2026-12-17T13:00:00Z'));
    // A short poll needs no reminder.
    const short = vote({ kind: 'POLL', closesAt: new Date('2026-12-14T09:00:00Z') });
    expect(openingPosts(short, 'Africa/Nairobi').map((p) => p.kind)).toEqual(['vote-open']);
  });

  it('reports winners, ties, motions and turnout', () => {
    const now = new Date();
    const tie = question({
      title: 'Head boy',
      choices: [
        { choiceId: 'a', votes: 4, percent: 50 },
        { choiceId: 'b', votes: 4, percent: 50 },
      ],
      winners: [],
      tied: ['a', 'b'],
      labels: new Map([
        ['a', { label: 'Brian Kamau', code: null }],
        ['b', { label: 'Kevin Otieno', code: null }],
      ]),
    });
    const post = resultsPost(vote(), [question({}), tie], { voted: 8, eligible: 10 }, now);
    expect(post.title).toBe('Results: Student council 2027');
    expect(post.body).toBe(
      [
        'Head girl: Wanjiru Mwangi (5 votes) is elected.',
        'Head boy: Brian Kamau and Kevin Otieno are level on 4 votes, so the returning officer decides.',
        'Turnout: 8 of 10 (80%).',
      ].join('\n\n'),
    );

    const motion = question({
      title: 'Approve the 2027 budget',
      method: 'YES_NO',
      choices: [
        { choiceId: 'y', votes: 6, percent: 66.7 },
        { choiceId: 'n', votes: 2, percent: 22.2 },
        { choiceId: 'x', votes: 1, percent: 11.1 },
      ],
      ballots: 9,
      outcome: 'passed',
      labels: new Map([
        ['y', { label: 'For', code: 'YES' }],
        ['n', { label: 'Against', code: 'NO' }],
        ['x', { label: 'Abstain', code: 'ABSTAIN' }],
      ]),
    });
    expect(
      resultsPost(vote({ kind: 'MOTION' }), [motion], { voted: 9, eligible: 9 }, now).body,
    ).toContain('Approve the 2027 budget: carried (6 for, 2 against, 1 abstained).');

    const poll = question({ title: 'Where should Grade 5 go?' });
    expect(
      resultsPost(vote({ kind: 'POLL' }), [poll], { voted: 8, eligible: 10 }, now).body,
    ).toContain('Where should Grade 5 go? Wanjiru Mwangi (5 votes) came top.');
  });
});
