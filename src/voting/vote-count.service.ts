import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { openingPosts, resultsPost, ResultQuestion, turnoutPost } from './news';
import { endOf, statusOf } from './rules';
import { QuestionResult, tallyQuestion } from './tally';

export const VOTE_INCLUDE = {
  questions: {
    orderBy: { position: 'asc' },
    include: { choices: { orderBy: { position: 'asc' } } },
  },
} satisfies Prisma.VoteInclude;

export type LoadedVote = Prisma.VoteGetPayload<{ include: typeof VOTE_INCLUDE }>;

export interface Turnout {
  eligible: number;
  voted: number;
  percent: number;
  byGroup: { label: string; eligible: number; voted: number }[];
}

export interface CountedQuestion extends QuestionResult {
  /** Named votes only: who picked each choice. */
  voters?: Record<string, string[]>;
}

const pct = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 1000) / 10 : 0);

/**
 * The count, and what follows from it: the results post, turnout milestones
 * and the emails. Shared by the organisers' side and the voters' side.
 */
@Injectable()
export class VoteCountService {
  private readonly logger = new Logger(VoteCountService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  async load(tenantId: string, id: string): Promise<LoadedVote> {
    const vote = await this.prisma.vote.findFirst({
      where: { id, tenantId, deletedAt: null },
      include: VOTE_INCLUDE,
    });
    if (!vote) throw new NotFoundException('Vote not found');
    return vote;
  }

  async turnout(voteId: string): Promise<Turnout> {
    const voters = await this.prisma.voteVoter.findMany({
      where: { voteId },
      select: { groupLabel: true, votedAt: true },
    });
    const groups = new Map<string, { label: string; eligible: number; voted: number }>();
    for (const v of voters) {
      const g = groups.get(v.groupLabel) ?? { label: v.groupLabel, eligible: 0, voted: 0 };
      g.eligible++;
      if (v.votedAt) g.voted++;
      groups.set(v.groupLabel, g);
    }
    const voted = voters.filter((v) => v.votedAt).length;
    return {
      eligible: voters.length,
      voted,
      percent: pct(voted, voters.length),
      byGroup: [...groups.values()].sort((a, b) => a.label.localeCompare(b.label)),
    };
  }

  /** The count for every question, from the stored ballots. */
  async count(vote: LoadedVote): Promise<CountedQuestion[]> {
    const [voters, ballots] = await Promise.all([
      this.prisma.voteVoter.findMany({
        where: { voteId: vote.id },
        select: { questionIds: true },
      }),
      this.prisma.voteBallot.findMany({
        where: { voteId: vote.id },
        select: { questionId: true, choiceIds: true, voterId: true },
      }),
    ]);
    const names = new Map<string, string>();
    if (!vote.secret) {
      const ids = [...new Set(ballots.flatMap((b) => (b.voterId ? [b.voterId] : [])))];
      const users = await this.prisma.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, firstName: true, lastName: true, email: true },
      });
      for (const u of users) {
        names.set(u.id, [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email);
      }
    }

    return vote.questions.map((q) => {
      const mine = ballots.filter((b) => b.questionId === q.id);
      const eligible = voters.filter((v) => v.questionIds.includes(q.id)).length;
      const result: CountedQuestion = tallyQuestion(
        {
          id: q.id,
          method: q.method,
          maxChoices: q.maxChoices,
          passRule: q.passRule,
          choices: q.choices,
        },
        mine,
        eligible,
        vote.quorumPercent,
      );
      if (!vote.secret) {
        result.voters = Object.fromEntries(
          q.choices.map((c) => [
            c.id,
            mine
              .filter((b) => b.voterId && b.choiceIds.includes(c.id))
              .map((b) => names.get(b.voterId!) ?? 'Unknown')
              .sort((a, b) => a.localeCompare(b)),
          ]),
        );
      }
      return result;
    });
  }

  private async school(tenantId: string) {
    return this.prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { name: true, timezone: true },
    });
  }

  /** At publish: the opening post (shown from when voting opens) and the reminder. */
  async announce(vote: LoadedVote, actorId: string): Promise<void> {
    const { timezone } = await this.school(vote.tenantId);
    await this.prisma.schoolNews.createMany({
      data: openingPosts(vote, timezone).map((p) => ({
        tenantId: vote.tenantId,
        voteId: vote.id,
        createdById: actorId,
        ...p,
      })),
      skipDuplicates: true,
    });
  }

  /** After a ballot: an election that passes half turnout gets a post. */
  async afterBallot(vote: LoadedVote): Promise<void> {
    if (vote.kind !== 'ELECTION') return;
    const [eligible, voted] = await Promise.all([
      this.prisma.voteVoter.count({ where: { voteId: vote.id } }),
      this.prisma.voteVoter.count({ where: { voteId: vote.id, votedAt: { not: null } } }),
    ]);
    // Small lists would make "half have voted" a roll call.
    if (eligible < 20 || voted * 2 < eligible) return;
    await this.prisma.schoolNews.createMany({
      data: [
        {
          tenantId: vote.tenantId,
          voteId: vote.id,
          ...turnoutPost(vote, 50, voted, eligible, new Date()),
        },
      ],
      skipDuplicates: true,
    });
  }

  /**
   * Posts the results of a vote once; true when this call wrote the post, so
   * only one caller sends the emails.
   */
  async postResults(vote: LoadedVote, now = new Date()): Promise<boolean> {
    const [counted, turnout] = await Promise.all([this.count(vote), this.turnout(vote.id)]);
    const labels = new Map(
      vote.questions.flatMap((q) => q.choices.map((c) => [c.id, { label: c.label, code: c.code }])),
    );
    const questions: ResultQuestion[] = counted.map((r, i) => ({
      ...r,
      title: vote.questions[i].title,
      method: vote.questions[i].method,
      labels,
    }));
    const post = resultsPost(vote, questions, turnout, now);
    const { count } = await this.prisma.schoolNews.createMany({
      data: [{ tenantId: vote.tenantId, voteId: vote.id, ...post }],
      skipDuplicates: true,
    });
    if (count === 1 && vote.notify) {
      void this.notify(vote, 'results', post.body);
    }
    return count === 1;
  }

  /**
   * Results that are due go out the first time anyone looks: votes whose
   * time ran out, unless the organisers release results themselves.
   */
  async settle(tenantId: string, now = new Date()): Promise<void> {
    const due = await this.prisma.vote.findMany({
      where: {
        tenantId,
        deletedAt: null,
        publishedAt: { not: null },
        release: { not: 'MANUAL' },
        OR: [{ closedAt: { not: null } }, { closesAt: { lte: now } }],
        news: { none: { kind: 'vote-results' } },
      },
      include: VOTE_INCLUDE,
      take: 10,
    });
    for (const vote of due) {
      await this.postResults(vote, endOf(vote) < now ? endOf(vote) : now).catch((e: unknown) =>
        this.logger.warn(`Results post for vote ${vote.id} failed: ${String(e)}`),
      );
    }
  }

  /**
   * Emails everyone on the list who can receive email (students cannot), in
   * the background: a failure is logged, never shown to the organiser.
   */
  async notify(vote: LoadedVote, what: 'open' | 'results', body: string): Promise<void> {
    try {
      const school = await this.school(vote.tenantId);
      const voters = await this.prisma.voteVoter.findMany({
        where: { voteId: vote.id, kind: { not: 'student' } },
        select: { user: { select: { email: true, firstName: true } } },
      });
      const status = statusOf(vote, new Date());
      const title =
        what === 'results'
          ? `Results: ${vote.title}`
          : status === 'upcoming'
            ? `Coming up: ${vote.title}`
            : `Voting is open: ${vote.title}`;
      for (const { user } of voters) {
        await this.mail.sendVoteNotice({
          to: user.email,
          firstName: user.firstName,
          schoolName: school.name,
          title,
          body,
          actionLabel: what === 'results' ? 'See the results' : 'Vote now',
          path: `/votes/${vote.id}`,
        });
      }
    } catch (e) {
      this.logger.warn(`Vote emails for ${vote.id} failed: ${String(e)}`);
    }
  }
}
