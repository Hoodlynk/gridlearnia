import { QuestionResult } from './tally';

/**
 * News posts GridLearnia writes for a vote, from fixed templates: nothing about
 * the vote or the people in it is sent anywhere to be written.
 */

export type VoteKindName = 'ELECTION' | 'POLL' | 'MOTION';

export interface NewsDraft {
  kind: string;
  title: string;
  body: string;
  publishedAt: Date;
}

interface VoteForNews {
  kind: VoteKindName;
  title: string;
  description: string | null;
  opensAt: Date;
  closesAt: Date;
}

const HOUR = 3_600_000;

/** "Friday 18 December, 4:00 pm" in the school's time zone. */
export function when(date: Date, timeZone: string): string {
  const day = new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone,
  }).format(date);
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone,
  })
    .format(date)
    .replace(/\s?(am|pm)$/i, (m) => ` ${m.trim().toLowerCase()}`);
  return `${day}, ${time}`;
}

const OPEN_TITLE: Record<VoteKindName, string> = {
  ELECTION: 'Voting is open',
  POLL: 'New poll',
  MOTION: 'A motion is open for voting',
};

/** Written when the vote is published, shown from the moment it opens. */
export function openingPosts(v: VoteForNews, timeZone: string): NewsDraft[] {
  const closes = when(v.closesAt, timeZone);
  const posts: NewsDraft[] = [
    {
      kind: 'vote-open',
      title: `${OPEN_TITLE[v.kind]}: ${v.title}`,
      body: [v.description?.trim(), `Voting closes on ${closes}.`].filter(Boolean).join('\n\n'),
      publishedAt: v.opensAt,
    },
  ];
  // A day's warning, when the vote runs long enough for one to help.
  if (v.kind !== 'POLL' && v.closesAt.getTime() - v.opensAt.getTime() > 36 * HOUR) {
    posts.push({
      kind: 'vote-reminder',
      title: `Voting closes tomorrow: ${v.title}`,
      body: `If you haven’t voted yet, there is still time. Voting closes on ${closes}.`,
      publishedAt: new Date(v.closesAt.getTime() - 24 * HOUR),
    });
  }
  return posts;
}

/** Turnout passing a milestone, for elections. */
export function turnoutPost(
  v: VoteForNews,
  milestone: 50 | 75,
  voted: number,
  eligible: number,
  now: Date,
): NewsDraft {
  return {
    kind: `vote-turnout-${milestone}`,
    title:
      milestone === 50
        ? `Half the voters have voted: ${v.title}`
        : `Three in four voters have voted: ${v.title}`,
    body: `${voted} of ${eligible} have voted so far. Voting closes when the polls close; make sure your voice is counted.`,
    publishedAt: now,
  };
}

export interface ResultQuestion extends QuestionResult {
  title: string;
  method: 'SINGLE' | 'MULTIPLE' | 'YES_NO';
  labels: Map<string, { label: string; code: string | null }>;
}

const listNames = (names: string[]) =>
  names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

const votes = (n: number) => `${n} vote${n === 1 ? '' : 's'}`;

function questionLine(kind: VoteKindName, q: ResultQuestion): string {
  const name = (id: string) => q.labels.get(id)?.label ?? 'Unknown';
  const votesOf = (id: string) => q.choices.find((c) => c.choiceId === id)!;
  // "Head girl: …", but "Where should we go? …"
  const head = /[?!.]$/.test(q.title) ? `${q.title} ` : `${q.title}: `;
  if (q.ballots - q.blank === 0) return `${head}no votes were cast.`;

  if (q.method === 'YES_NO') {
    const count = (code: string) =>
      q.choices.find((c) => q.labels.get(c.choiceId)?.code === code)?.votes ?? 0;
    const tally = `${count('YES')} for, ${count('NO')} against, ${count('ABSTAIN')} abstained`;
    if (!q.quorumMet) return `${head}not decided, as too few voted for a quorum (${tally}).`;
    return `${head}${q.outcome === 'passed' ? 'carried' : 'not carried'} (${tally}).`;
  }

  const parts: string[] = [];
  if (q.winners.length > 0) {
    const named = listNames(q.winners.map((id) => `${name(id)} (${votes(votesOf(id).votes)})`));
    const several = q.winners.length > 1;
    parts.push(
      kind === 'ELECTION' ? `${named} ${several ? 'are' : 'is'} elected` : `${named} came top`,
    );
  }
  if (q.tied.length > 0) {
    const decides = kind === 'ELECTION' ? 'the returning officer decides' : 'the organisers decide';
    parts.push(
      `${listNames(q.tied.map(name))} are level on ${votes(votesOf(q.tied[0]).votes)}, so ${decides}`,
    );
  }
  let line = `${head}${parts.join('; ')}.`;
  if (!q.quorumMet) line += ' Turnout was below the quorum, so this result does not stand.';
  return line;
}

export function resultsPost(
  v: VoteForNews,
  questions: ResultQuestion[],
  turnout: { voted: number; eligible: number },
  now: Date,
): NewsDraft {
  const pct = turnout.eligible ? Math.round((turnout.voted / turnout.eligible) * 100) : 0;
  return {
    kind: 'vote-results',
    title: `Results: ${v.title}`,
    body: [
      ...questions.map((q) => questionLine(v.kind, q)),
      `Turnout: ${turnout.voted} of ${turnout.eligible} (${pct}%).`,
    ].join('\n\n'),
    publishedAt: now,
  };
}
