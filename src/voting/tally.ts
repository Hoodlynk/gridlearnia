/**
 * Counting votes. Pure, so the count can be re-run from the stored ballots at
 * any time and always gives the same answer.
 */

export type Method = 'SINGLE' | 'MULTIPLE' | 'YES_NO';
export type PassRule = 'SIMPLE_MAJORITY' | 'TWO_THIRDS';

export interface TallyQuestion {
  id: string;
  method: Method;
  maxChoices: number;
  passRule: PassRule;
  choices: { id: string; code: string | null }[];
}

export interface QuestionResult {
  questionId: string;
  /** People who could vote on this question. */
  eligible: number;
  /** Ballots cast for it, blanks included. */
  ballots: number;
  /** Ballots that picked nothing. */
  blank: number;
  turnoutPercent: number;
  choices: { choiceId: string; votes: number; percent: number }[];
  /** Elected or chosen. Excludes any tied at the last place. */
  winners: string[];
  /** Level for the last seat: the returning officer decides between them. */
  tied: string[];
  /** Motions only. */
  outcome?: 'passed' | 'failed';
  /** False when turnout is under the quorum: the result does not stand. */
  quorumMet: boolean;
}

const pct = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 1000) / 10 : 0);

export function tallyQuestion(
  q: TallyQuestion,
  ballots: { choiceIds: string[] }[],
  eligible: number,
  quorumPercent: number | null,
): QuestionResult {
  const counts = new Map(q.choices.map((c) => [c.id, 0]));
  let blank = 0;
  for (const b of ballots) {
    const picked = [...new Set(b.choiceIds)].filter((id) => counts.has(id));
    if (picked.length === 0) blank++;
    for (const id of picked) counts.set(id, counts.get(id)! + 1);
  }
  const voted = ballots.length - blank;
  const choices = q.choices.map((c) => ({
    choiceId: c.id,
    votes: counts.get(c.id)!,
    percent: pct(counts.get(c.id)!, voted),
  }));
  const quorumMet = quorumPercent == null || pct(ballots.length, eligible) >= quorumPercent;

  const result: QuestionResult = {
    questionId: q.id,
    eligible,
    ballots: ballots.length,
    blank,
    turnoutPercent: pct(ballots.length, eligible),
    choices,
    winners: [],
    tied: [],
    quorumMet,
  };

  if (q.method === 'YES_NO') {
    const votesFor = (code: string) =>
      choices.find((c) => q.choices.find((x) => x.id === c.choiceId)?.code === code)?.votes ?? 0;
    const yes = votesFor('YES');
    const no = votesFor('NO');
    const passed =
      q.passRule === 'TWO_THIRDS' ? yes + no > 0 && yes * 3 >= (yes + no) * 2 : yes > no;
    result.outcome = passed && quorumMet ? 'passed' : 'failed';
    return result;
  }

  // The most votes win the seats; anyone level with the last seat is tied, not elected.
  const seats = q.method === 'SINGLE' ? 1 : Math.max(1, q.maxChoices);
  const ranked = choices.filter((c) => c.votes > 0).sort((a, b) => b.votes - a.votes);
  if (ranked.length <= seats) {
    result.winners = ranked.map((c) => c.choiceId);
    return result;
  }
  const cut = ranked[seats - 1].votes;
  const above = ranked.filter((c) => c.votes > cut);
  const level = ranked.filter((c) => c.votes === cut);
  if (above.length + level.length <= seats) {
    result.winners = [...above, ...level].map((c) => c.choiceId);
  } else {
    result.winners = above.map((c) => c.choiceId);
    result.tied = level.map((c) => c.choiceId);
  }
  return result;
}
