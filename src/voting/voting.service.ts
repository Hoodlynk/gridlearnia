import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { PORTAL_ROLE_KEYS } from '../rbac/rbac.constants';
import {
  CreateVoteDto,
  GroupMembersDto,
  QuestionInputDto,
  UpdateVoteDto,
  VotingGroupDto,
} from './dto/voting.dto';
import { parseElectorate, VoterRule } from './electorate';
import { ElectorateService } from './electorate.service';
import { when } from './news';
import { Kind, organiserSeesResults, planQuestions, QuestionPlan, statusOf } from './rules';
import { LoadedVote, VoteCountService } from './vote-count.service';

/** Who is asking, and how far their voting permission reaches. */
interface Actor {
  userId: string;
  /** voting:manage: elections, motions, any vote, any voter list. */
  manager: boolean;
}

const MAX_WINDOW_MS = 90 * 24 * 3_600_000;

/** Organising votes: drafts, publishing, closing, results, voting groups. */
@Injectable()
export class VotingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rbac: RbacService,
    private readonly electorate: ElectorateService,
    private readonly counts: VoteCountService,
    private readonly audit: AuditService,
  ) {}

  async actor(tenantId: string, userId: string): Promise<Actor> {
    const access = await this.rbac.getAccess(userId, tenantId);
    return { userId, manager: this.rbac.can(access, 'voting:manage') };
  }

  // ── Who a non-manager may ask ──────────────────────────────────────────────

  /**
   * Staff without voting:manage hold their own polls, for the classes they
   * teach (students or parents), for staff, and for groups they sit on.
   */
  private async assertReach(tenantId: string, actor: Actor, rules: VoterRule[]) {
    if (actor.manager) return;
    const classIds = new Set<string>();
    for (const r of rules) {
      if (r.type === 'students' || r.type === 'guardians') {
        if (r.gradeIds?.length || !r.classIds?.length) {
          throw new ForbiddenException('Choose the classes you teach for this poll');
        }
        r.classIds.forEach((id) => classIds.add(id));
      }
      if (r.type === 'group') {
        const member = await this.prisma.votingGroupMember.count({
          where: { tenantId, groupId: r.groupId, userId: actor.userId },
        });
        if (!member) throw new ForbiddenException('You can only ask groups you are in');
      }
    }
    if (classIds.size === 0) return;
    const staff = await this.prisma.staff.findFirst({
      where: { tenantId, userId: actor.userId, deletedAt: null },
      select: {
        teachingAssignments: { select: { classId: true } },
        classesAsClassTeacher: { where: { deletedAt: null }, select: { id: true } },
      },
    });
    const mine = new Set([
      ...(staff?.teachingAssignments.map((a) => a.classId) ?? []),
      ...(staff?.classesAsClassTeacher.map((c) => c.id) ?? []),
    ]);
    if ([...classIds].some((id) => !mine.has(id))) {
      throw new ForbiddenException('You can only ask classes you teach');
    }
  }

  private assertKind(actor: Actor, kind: Kind) {
    if (!actor.manager && kind !== 'POLL') {
      throw new ForbiddenException(
        'Only those who run school votes can hold elections and motions',
      );
    }
  }

  /** A manager may change any vote; anyone else, only polls they made. */
  private async editable(tenantId: string, actor: Actor, id: string): Promise<LoadedVote> {
    const vote = await this.counts.load(tenantId, id);
    if (!actor.manager && (vote.createdById !== actor.userId || vote.kind !== 'POLL')) {
      throw new NotFoundException('Vote not found');
    }
    return vote;
  }

  /** Every rule set in the vote, checked and held to what the actor may ask. */
  private async checkRules(
    tenantId: string,
    actor: Actor,
    electorate: unknown,
    questions: QuestionPlan[],
  ): Promise<VoterRule[]> {
    const rules = parseElectorate(electorate, { allowEmpty: true });
    for (const set of [rules, ...questions.map((q) => q.electorate ?? [])]) {
      await this.assertReach(tenantId, actor, set);
    }
    return rules;
  }

  private window(opensAt: Date, closesAt: Date) {
    if (Number.isNaN(opensAt.getTime()) || Number.isNaN(closesAt.getTime())) {
      throw new BadRequestException('Give a date and time for opening and closing');
    }
    if (closesAt <= opensAt) throw new BadRequestException('Voting must close after it opens');
    if (closesAt.getTime() - opensAt.getTime() > MAX_WINDOW_MS) {
      throw new BadRequestException('A vote can stay open for at most 90 days');
    }
  }

  private questionRows(tenantId: string, voteId: string, plans: QuestionPlan[]) {
    return plans.map((q) => ({
      tenantId,
      voteId,
      position: q.position,
      title: q.title,
      description: q.description,
      method: q.method,
      maxChoices: q.maxChoices,
      passRule: q.passRule,
      electorate: (q.electorate ?? Prisma.DbNull) as Prisma.InputJsonValue,
      choices: { create: q.choices.map((c) => ({ tenantId, ...c })) },
    }));
  }

  // ── Votes ──────────────────────────────────────────────────────────────────

  async list(tenantId: string, actor: Actor) {
    await this.counts.settle(tenantId);
    const now = new Date();
    const votes = await this.prisma.vote.findMany({
      where: {
        tenantId,
        deletedAt: null,
        ...(actor.manager ? {} : { createdById: actor.userId }),
      },
      orderBy: [{ opensAt: 'desc' }],
      take: 200,
      select: {
        id: true,
        kind: true,
        title: true,
        secret: true,
        release: true,
        opensAt: true,
        closesAt: true,
        closedAt: true,
        publishedAt: true,
        resultsPublishedAt: true,
        createdById: true,
        _count: { select: { voters: true, questions: true } },
      },
    });
    const voted = await this.prisma.voteVoter.groupBy({
      by: ['voteId'],
      where: { voteId: { in: votes.map((v) => v.id) }, votedAt: { not: null } },
      _count: { _all: true },
    });
    const votedBy = new Map(voted.map((v) => [v.voteId, v._count._all]));
    return votes.map(({ _count, ...v }) => ({
      ...v,
      status: statusOf(v, now),
      questions: _count.questions,
      eligible: _count.voters,
      voted: votedBy.get(v.id) ?? 0,
    }));
  }

  async get(tenantId: string, actor: Actor, id: string) {
    await this.counts.settle(tenantId);
    const vote = await this.editable(tenantId, actor, id);
    const status = statusOf(vote, new Date());
    const [turnout, creator] = await Promise.all([
      status === 'draft' ? null : this.counts.turnout(vote.id),
      vote.createdById
        ? this.prisma.user.findUnique({
            where: { id: vote.createdById },
            select: { firstName: true, lastName: true },
          })
        : null,
    ]);
    const showResults = status !== 'draft' && organiserSeesResults(vote, status);
    return {
      ...vote,
      status,
      createdBy: creator ? [creator.firstName, creator.lastName].filter(Boolean).join(' ') : null,
      turnout,
      results: showResults ? await this.counts.count(vote) : null,
    };
  }

  async create(tenantId: string, actor: Actor, dto: CreateVoteDto) {
    this.assertKind(actor, dto.kind);
    const plans = planQuestions(dto.kind, dto.questions);
    const rules = await this.checkRules(tenantId, actor, dto.electorate, plans);
    const opensAt = new Date(dto.opensAt);
    const closesAt = new Date(dto.closesAt);
    this.window(opensAt, closesAt);

    const vote = await this.prisma.$transaction(async (tx) => {
      const created = await tx.vote.create({
        data: {
          tenantId,
          kind: dto.kind,
          title: dto.title.trim(),
          description: dto.description?.trim() || null,
          secret: dto.secret ?? true,
          release: dto.release ?? 'AFTER_CLOSE',
          quorumPercent: dto.quorumPercent ?? null,
          electorate: rules as unknown as Prisma.InputJsonValue,
          opensAt,
          closesAt,
          notify: dto.notify ?? true,
          createdById: actor.userId,
        },
      });
      for (const q of this.questionRows(tenantId, created.id, plans)) {
        await tx.voteQuestion.create({ data: q });
      }
      return created;
    });
    void this.audit.record({
      action: 'vote.created',
      tenantId,
      actorId: actor.userId,
      resourceType: 'vote',
      resourceId: vote.id,
      metadata: { kind: vote.kind },
      summary: `Draft ${vote.kind.toLowerCase()} "${vote.title}" created`,
    });
    return this.get(tenantId, actor, vote.id);
  }

  async update(tenantId: string, actor: Actor, id: string, dto: UpdateVoteDto) {
    const vote = await this.editable(tenantId, actor, id);
    const status = statusOf(vote, new Date());

    if (status !== 'draft') {
      const fixed = (
        ['secret', 'release', 'quorumPercent', 'electorate', 'opensAt', 'questions'] as const
      ).filter((k) => dto[k] !== undefined);
      if (fixed.length) {
        throw new ConflictException(
          'This vote is published: its voters, questions and rules can no longer change',
        );
      }
      if (status === 'closed') throw new ConflictException('This vote has closed');
      let closesAt: Date | undefined;
      if (dto.closesAt) {
        closesAt = new Date(dto.closesAt);
        if (closesAt < vote.closesAt) {
          throw new ConflictException('Voting can be extended, not cut short: close it instead');
        }
        this.window(vote.opensAt, closesAt);
      }
      await this.prisma.vote.update({
        where: { id },
        data: {
          title: dto.title?.trim() || undefined,
          description: dto.description === undefined ? undefined : dto.description.trim() || null,
          notify: dto.notify,
          closesAt,
        },
      });
      if (closesAt) {
        // The reminder follows the new closing time.
        await this.prisma.schoolNews.updateMany({
          where: { voteId: id, kind: 'vote-reminder' },
          data: { publishedAt: new Date(closesAt.getTime() - 24 * 3_600_000) },
        });
      }
      void this.audit.record({
        action: 'vote.updated',
        tenantId,
        actorId: actor.userId,
        resourceType: 'vote',
        resourceId: id,
        metadata: { fields: Object.keys(dto) },
        summary: `Published vote "${vote.title}" changed`,
      });
      return this.get(tenantId, actor, id);
    }

    const plans = dto.questions ? planQuestions(vote.kind, dto.questions) : null;
    const rules = await this.checkRules(
      tenantId,
      actor,
      dto.electorate ?? vote.electorate,
      plans ?? planQuestions(vote.kind, vote.questions.map(asInput)),
    );
    const opensAt = dto.opensAt ? new Date(dto.opensAt) : vote.opensAt;
    const closesAt = dto.closesAt ? new Date(dto.closesAt) : vote.closesAt;
    this.window(opensAt, closesAt);

    await this.prisma.$transaction(async (tx) => {
      await tx.vote.update({
        where: { id },
        data: {
          title: dto.title?.trim() || undefined,
          description: dto.description === undefined ? undefined : dto.description.trim() || null,
          secret: dto.secret,
          release: dto.release,
          quorumPercent: dto.quorumPercent,
          electorate: rules as unknown as Prisma.InputJsonValue,
          opensAt,
          closesAt,
          notify: dto.notify,
        },
      });
      if (plans) {
        await tx.voteQuestion.deleteMany({ where: { voteId: id } });
        for (const q of this.questionRows(tenantId, id, plans)) {
          await tx.voteQuestion.create({ data: q });
        }
      }
    });
    return this.get(tenantId, actor, id);
  }

  /** What the voter rules come to today, before publishing. */
  async preview(tenantId: string, actor: Actor, electorate: unknown) {
    const rules = parseElectorate(electorate, { allowEmpty: true });
    await this.assertReach(tenantId, actor, rules);
    return this.electorate.summary(tenantId, rules);
  }

  /**
   * Fixes the voter list and the questions, writes the news, and emails those
   * on the list. A start time already past opens voting now.
   */
  async publish(tenantId: string, actor: Actor, id: string) {
    const vote = await this.editable(tenantId, actor, id);
    if (vote.publishedAt) throw new ConflictException('This vote is already published');
    const now = new Date();
    if (vote.closesAt <= now) throw new BadRequestException('The closing time has passed');
    const plans = planQuestions(vote.kind, vote.questions.map(asInput));
    const rules = await this.checkRules(tenantId, actor, vote.electorate, plans);
    if (rules.length === 0) throw new BadRequestException('Say who can vote');

    const everyone = await this.electorate.resolve(tenantId, rules);
    // A question with its own rules goes to the people in both lists.
    const narrowed = new Map<string, Set<string>>();
    for (const q of vote.questions) {
      if (!q.electorate) continue;
      const own = await this.electorate.resolve(tenantId, parseElectorate(q.electorate));
      narrowed.set(q.id, new Set(own.map((e) => e.userId)));
    }
    const rows = everyone
      .map((e) => ({
        ...e,
        questionIds: vote.questions
          .filter((q) => !narrowed.has(q.id) || narrowed.get(q.id)!.has(e.userId))
          .map((q) => q.id),
      }))
      .filter((e) => e.questionIds.length > 0);
    if (rows.length === 0) {
      throw new BadRequestException('Nobody in this voter list can sign in to vote yet');
    }

    const opensAt = vote.opensAt < now ? now : vote.opensAt;
    const published = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.vote.updateMany({
        where: { id, publishedAt: null },
        data: { publishedAt: now, opensAt },
      });
      if (count !== 1) throw new ConflictException('This vote is already published');
      await tx.voteVoter.createMany({
        data: rows.map((e) => ({
          tenantId,
          voteId: id,
          userId: e.userId,
          kind: e.kind,
          groupLabel: e.groupLabel.slice(0, 150),
          questionIds: e.questionIds,
        })),
      });
      return { ...vote, publishedAt: now, opensAt };
    });

    await this.counts.announce(published, actor.userId);
    if (published.notify) {
      const { timezone } = await this.prisma.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { timezone: true },
      });
      const window =
        opensAt > now
          ? `Voting opens on ${when(opensAt, timezone)} and closes on ${when(published.closesAt, timezone)}.`
          : `Voting closes on ${when(published.closesAt, timezone)}.`;
      void this.counts.notify(
        published,
        'open',
        [published.description, window].filter(Boolean).join('\n\n'),
      );
    }
    void this.audit.record({
      action: 'vote.published',
      tenantId,
      actorId: actor.userId,
      resourceType: 'vote',
      resourceId: id,
      metadata: { voters: rows.length, kind: vote.kind, secret: vote.secret },
      summary: `Vote "${vote.title}" published to ${rows.length} voters`,
    });
    return this.get(tenantId, actor, id);
  }

  async close(tenantId: string, actor: Actor, id: string) {
    const vote = await this.editable(tenantId, actor, id);
    const status = statusOf(vote, new Date());
    if (status !== 'open' && status !== 'upcoming') {
      throw new ConflictException('Only a vote that is open or about to open can be closed');
    }
    const closedAt = new Date();
    await this.prisma.vote.update({ where: { id }, data: { closedAt } });
    // A reminder that has not shown yet no longer applies.
    await this.prisma.schoolNews.updateMany({
      where: { voteId: id, kind: 'vote-reminder', publishedAt: { gt: closedAt } },
      data: { deletedAt: closedAt },
    });
    if (vote.release !== 'MANUAL') await this.counts.postResults({ ...vote, closedAt }, closedAt);
    void this.audit.record({
      action: 'vote.closed',
      tenantId,
      actorId: actor.userId,
      resourceType: 'vote',
      resourceId: id,
      summary: `Vote "${vote.title}" closed early`,
    });
    return this.get(tenantId, actor, id);
  }

  /** Results the organisers release themselves, once they have checked them. */
  async publishResults(tenantId: string, actor: Actor, id: string) {
    const vote = await this.editable(tenantId, actor, id);
    if (statusOf(vote, new Date()) !== 'closed') {
      throw new ConflictException('Results can be released once voting has closed');
    }
    if (vote.release !== 'MANUAL' || vote.resultsPublishedAt) {
      throw new ConflictException('These results are already out');
    }
    const now = new Date();
    await this.prisma.vote.update({ where: { id }, data: { resultsPublishedAt: now } });
    await this.counts.postResults({ ...vote, resultsPublishedAt: now }, now);
    void this.audit.record({
      action: 'vote.results-published',
      tenantId,
      actorId: actor.userId,
      resourceType: 'vote',
      resourceId: id,
      summary: `Results of "${vote.title}" released`,
    });
    return this.get(tenantId, actor, id);
  }

  /** A draft goes for good; a published vote is withdrawn with its news. */
  async remove(tenantId: string, actor: Actor, id: string) {
    const vote = await this.editable(tenantId, actor, id);
    if (!vote.publishedAt) {
      await this.prisma.vote.delete({ where: { id } });
    } else {
      const now = new Date();
      await this.prisma.$transaction([
        this.prisma.vote.update({ where: { id }, data: { deletedAt: now } }),
        this.prisma.schoolNews.updateMany({ where: { voteId: id }, data: { deletedAt: now } }),
      ]);
    }
    void this.audit.record({
      action: vote.publishedAt ? 'vote.withdrawn' : 'vote.deleted',
      tenantId,
      actorId: actor.userId,
      resourceType: 'vote',
      resourceId: id,
      critical: !!vote.publishedAt,
      summary: vote.publishedAt
        ? `Published vote "${vote.title}" withdrawn`
        : `Draft vote "${vote.title}" deleted`,
    });
  }

  // ── People and groups ─────────────────────────────────────────────────────

  /** People in the school, for adding to a voting group. */
  async people(tenantId: string, q: string) {
    const term = q.trim();
    if (term.length < 2) return [];
    const words = term.split(/\s+/).slice(0, 3);
    const members = await this.prisma.membership.findMany({
      where: {
        tenantId,
        isActive: true,
        removedAt: null,
        user: {
          isActive: true,
          AND: words.map((w) => ({
            OR: [
              { firstName: { contains: w, mode: 'insensitive' as const } },
              { lastName: { contains: w, mode: 'insensitive' as const } },
              { email: { contains: w, mode: 'insensitive' as const } },
            ],
          })),
        },
      },
      take: 20,
      select: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            userRoles: {
              where: { tenantId, role: { archivedAt: null } },
              select: { role: { select: { key: true, name: true } } },
            },
          },
        },
      },
    });
    return members.map(({ user }) => {
      const staffRole = user.userRoles.find((r) => !PORTAL_ROLE_KEYS.includes(r.role.key));
      const role =
        staffRole?.role.name ??
        (user.userRoles.some((r) => r.role.key === 'PARENT')
          ? 'Parent'
          : user.userRoles.some((r) => r.role.key === 'STUDENT')
            ? 'Student'
            : 'Member');
      return {
        userId: user.id,
        name: [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email,
        role,
      };
    });
  }

  async groups(tenantId: string, actor: Actor) {
    const groups = await this.prisma.votingGroup.findMany({
      where: {
        tenantId,
        deletedAt: null,
        ...(actor.manager ? {} : { members: { some: { userId: actor.userId } } }),
      },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        description: true,
        members: {
          orderBy: { createdAt: 'asc' },
          select: {
            userId: true,
            title: true,
            user: { select: { firstName: true, lastName: true, email: true } },
          },
        },
      },
    });
    return groups.map((g) => ({
      ...g,
      members: g.members.map((m) => ({
        userId: m.userId,
        title: m.title,
        name: [m.user.firstName, m.user.lastName].filter(Boolean).join(' ') || m.user.email,
      })),
    }));
  }

  async createGroup(tenantId: string, actorId: string, dto: VotingGroupDto) {
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Give the group a name');
    const group = await this.prisma.votingGroup.create({
      data: { tenantId, name, description: dto.description?.trim() || null },
    });
    void this.audit.record({
      action: 'voting-group.created',
      tenantId,
      actorId,
      resourceType: 'voting-group',
      resourceId: group.id,
      summary: `Voting group "${name}" created`,
    });
    return group;
  }

  private async group(tenantId: string, id: string) {
    const group = await this.prisma.votingGroup.findFirst({
      where: { id, tenantId, deletedAt: null },
    });
    if (!group) throw new NotFoundException('Group not found');
    return group;
  }

  async updateGroup(tenantId: string, id: string, dto: VotingGroupDto) {
    await this.group(tenantId, id);
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Give the group a name');
    return this.prisma.votingGroup.update({
      where: { id },
      data: { name, description: dto.description?.trim() || null },
    });
  }

  /** Replaces the membership. Votes already published keep the list they had. */
  async setMembers(tenantId: string, actorId: string, id: string, dto: GroupMembersDto) {
    const group = await this.group(tenantId, id);
    const ids = [...new Set(dto.members.map((m) => m.userId))];
    const known = await this.prisma.membership.count({
      where: { tenantId, userId: { in: ids }, removedAt: null },
    });
    if (known !== ids.length) {
      throw new BadRequestException('Everyone in a group must be a member of this school');
    }
    const titles = new Map(dto.members.map((m) => [m.userId, m.title?.trim() || null]));
    await this.prisma.$transaction([
      this.prisma.votingGroupMember.deleteMany({ where: { groupId: id } }),
      this.prisma.votingGroupMember.createMany({
        data: ids.map((userId) => ({ tenantId, groupId: id, userId, title: titles.get(userId) })),
      }),
    ]);
    void this.audit.record({
      action: 'voting-group.members-set',
      tenantId,
      actorId,
      resourceType: 'voting-group',
      resourceId: id,
      metadata: { members: ids.length },
      summary: `Voting group "${group.name}" now has ${ids.length} members`,
    });
    return (await this.groups(tenantId, { userId: actorId, manager: true })).find(
      (g) => g.id === id,
    );
  }

  async removeGroup(tenantId: string, actorId: string, id: string) {
    const group = await this.group(tenantId, id);
    await this.prisma.votingGroup.update({ where: { id }, data: { deletedAt: new Date() } });
    void this.audit.record({
      action: 'voting-group.deleted',
      tenantId,
      actorId,
      resourceType: 'voting-group',
      resourceId: id,
      summary: `Voting group "${group.name}" deleted`,
    });
  }
}

/** A stored question back in the shape the planner checks. */
function asInput(q: LoadedVote['questions'][number]): QuestionInputDto {
  return {
    title: q.title,
    description: q.description ?? undefined,
    method: q.method,
    maxChoices: q.maxChoices,
    passRule: q.passRule,
    electorate: (q.electorate as unknown[] | null) ?? undefined,
    choices: q.choices.map((c) => ({ label: c.label, description: c.description ?? undefined })),
  };
}
