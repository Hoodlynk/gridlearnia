import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { CastBallotDto } from './dto/voting.dto';
import { checkAnswers, makeReceipt, normaliseReceipt, statusOf, voterSeesResults } from './rules';
import { VoteCountService } from './vote-count.service';

/**
 * The voter's side, open to anyone in the school: the votes they are on the
 * list for, casting a ballot, checking a receipt, and the news.
 */
@Injectable()
export class BallotsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rbac: RbacService,
    private readonly counts: VoteCountService,
    private readonly audit: AuditService,
  ) {}

  /** Voting switched off for the school hides everything here. */
  private async enabled(tenantId: string, userId: string): Promise<boolean> {
    const access = await this.rbac.getAccess(userId, tenantId);
    return !access.offModules.has('voting');
  }

  private async roll(tenantId: string, userId: string, voteId: string) {
    if (!(await this.enabled(tenantId, userId))) throw new NotFoundException('Vote not found');
    const row = await this.prisma.voteVoter.findFirst({
      where: { tenantId, voteId, userId, vote: { deletedAt: null, publishedAt: { not: null } } },
    });
    if (!row) throw new NotFoundException('Vote not found');
    return row;
  }

  async mine(tenantId: string, userId: string) {
    if (!(await this.enabled(tenantId, userId))) return [];
    await this.counts.settle(tenantId);
    const now = new Date();
    const rows = await this.prisma.voteVoter.findMany({
      where: { tenantId, userId, vote: { deletedAt: null, publishedAt: { not: null } } },
      select: {
        votedAt: true,
        vote: {
          select: {
            id: true,
            kind: true,
            title: true,
            description: true,
            secret: true,
            release: true,
            opensAt: true,
            closesAt: true,
            closedAt: true,
            publishedAt: true,
            resultsPublishedAt: true,
          },
        },
      },
      orderBy: { vote: { closesAt: 'desc' } },
      take: 100,
    });
    const order = { open: 0, upcoming: 1, closed: 2, draft: 3 };
    return rows
      .map(({ votedAt, vote }) => {
        const status = statusOf(vote, now);
        return {
          id: vote.id,
          kind: vote.kind,
          title: vote.title,
          description: vote.description,
          secret: vote.secret,
          opensAt: vote.opensAt,
          closesAt: vote.closedAt ?? vote.closesAt,
          status,
          voted: votedAt !== null,
          resultsReady: voterSeesResults(vote, status, votedAt !== null),
        };
      })
      .filter(
        (v) => v.status !== 'closed' || v.closesAt > new Date(now.getTime() - 60 * 86_400_000),
      )
      .sort((a, b) => order[a.status] - order[b.status]);
  }

  async get(tenantId: string, userId: string, voteId: string) {
    const row = await this.roll(tenantId, userId, voteId);
    await this.counts.settle(tenantId);
    const vote = await this.counts.load(tenantId, voteId);
    const status = statusOf(vote, new Date());
    const voted = row.votedAt !== null;
    const showResults = voterSeesResults(vote, status, voted);
    const [results, turnout] = showResults
      ? await Promise.all([this.counts.count(vote), this.counts.turnout(vote.id)])
      : [null, null];
    return {
      id: vote.id,
      kind: vote.kind,
      title: vote.title,
      description: vote.description,
      secret: vote.secret,
      release: vote.release,
      quorumPercent: vote.quorumPercent,
      opensAt: vote.opensAt,
      closesAt: vote.closedAt ?? vote.closesAt,
      status,
      voted,
      votedAt: row.votedAt,
      questions: vote.questions
        .filter((q) => row.questionIds.includes(q.id))
        .map((q) => ({
          id: q.id,
          title: q.title,
          description: q.description,
          method: q.method,
          maxChoices: q.maxChoices,
          passRule: q.passRule,
          choices: q.choices.map((c) => ({
            id: c.id,
            label: c.label,
            description: c.description,
            code: c.code,
          })),
        })),
      // Results cover every question, so a class rep's count shows school-wide.
      results: results
        ? {
            turnout: {
              eligible: turnout!.eligible,
              voted: turnout!.voted,
              percent: turnout!.percent,
            },
            questions: vote.questions.map((q, i) => ({
              ...results[i],
              title: q.title,
              method: q.method,
              choices: results[i].choices.map((r) => {
                const c = q.choices.find((x) => x.id === r.choiceId)!;
                return { ...r, label: c.label, code: c.code };
              }),
            })),
          }
        : null,
    };
  }

  /**
   * Records a ballot. The voter list says that they voted; the ballots say
   * what was chosen. In a secret vote nothing joins the two, except the
   * receipt, which only the voter is given.
   */
  async cast(tenantId: string, userId: string, voteId: string, dto: CastBallotDto) {
    const row = await this.roll(tenantId, userId, voteId);
    const vote = await this.counts.load(tenantId, voteId);
    const now = new Date();
    const status = statusOf(vote, now);
    if (status === 'upcoming') throw new ConflictException('Voting has not opened yet');
    if (status !== 'open') throw new ConflictException('Voting has closed');
    if (row.votedAt) throw new ConflictException('You have already voted');

    const answers = checkAnswers(vote.questions, row.questionIds, dto.answers);
    const receipt = makeReceipt();
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.voteVoter.updateMany({
        where: { id: row.id, votedAt: null },
        data: { votedAt: now },
      });
      if (count !== 1) throw new ConflictException('You have already voted');
      await tx.voteBallot.createMany({
        data: answers.map((a) => ({
          tenantId,
          voteId,
          questionId: a.questionId,
          choiceIds: a.choiceIds,
          receipt,
          voterId: vote.secret ? null : userId,
        })),
      });
    });
    void this.counts.afterBallot(vote).catch(() => undefined);
    void this.audit.record({
      action: 'vote.ballot-cast',
      tenantId,
      actorId: userId,
      resourceType: 'vote',
      resourceId: voteId,
      // Never the choices: the audit trail says who voted, not how.
      summary: `Ballot cast in "${vote.title}"`,
    });
    const status2 = statusOf(vote, new Date());
    return { receipt, resultsReady: voterSeesResults(vote, status2, true) };
  }

  /** What a receipt recorded: lets a voter see their ballot was counted as cast. */
  async verify(tenantId: string, userId: string, voteId: string, input: string) {
    await this.roll(tenantId, userId, voteId);
    const receipt = normaliseReceipt(input);
    if (!receipt)
      throw new BadRequestException('A receipt is 8 letters and numbers, like K7QX-M3PA');
    const vote = await this.counts.load(tenantId, voteId);
    const ballots = await this.prisma.voteBallot.findMany({
      where: { voteId, receipt },
      select: { questionId: true, choiceIds: true },
    });
    if (ballots.length === 0) throw new NotFoundException('No ballot has that receipt');
    return {
      receipt,
      questions: vote.questions
        .filter((q) => ballots.some((b) => b.questionId === q.id))
        .map((q) => {
          const picked = ballots.find((b) => b.questionId === q.id)!.choiceIds;
          return {
            title: q.title,
            choices: q.choices.filter((c) => picked.includes(c.id)).map((c) => c.label),
          };
        }),
    };
  }

  /**
   * School news for this person: posts about votes they are on the list for,
   * every vote for those who run voting, and posts for the whole school.
   */
  async news(tenantId: string, userId: string, limit = 20) {
    if (!(await this.enabled(tenantId, userId))) return [];
    await this.counts.settle(tenantId);
    const access = await this.rbac.getAccess(userId, tenantId);
    const manager = this.rbac.can(access, 'voting:manage');
    const posts = await this.prisma.schoolNews.findMany({
      where: {
        tenantId,
        deletedAt: null,
        publishedAt: { lte: new Date() },
        OR: [
          { voteId: null },
          {
            vote: {
              deletedAt: null,
              ...(manager
                ? {}
                : { OR: [{ voters: { some: { userId } } }, { createdById: userId }] }),
            },
          },
        ],
      },
      orderBy: { publishedAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 50),
      select: { id: true, kind: true, title: true, body: true, publishedAt: true, voteId: true },
    });
    return posts;
  }
}
