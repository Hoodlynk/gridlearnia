import { DbScopes } from '../../src/prisma/db-scope';
import { bootApp, TestApp } from './support/app';
import { seedSchool, SeededSchool } from './support/seed';

/**
 * Voting end to end: a board votes in a secret election. Only those on the
 * list see the ballot, each votes once, nothing ties a ballot to a voter, the
 * count waits for the close, and the results are posted as news.
 */
describe('voting', () => {
  let t: TestApp;
  let school: SeededSchool;
  let admin: string;
  let member: string;
  let memberId: string;
  let outsider: string;
  let teacher: string;
  let groupId: string;
  let voteId: string;
  let candidates: string[];

  const platform = <T>(fn: () => Promise<T>) => DbScopes.asPlatform('test setup', fn);
  const api = (method: string, url: string, token?: string, body?: unknown) =>
    t.request(method, `/api/v1${url}`, token, body);

  beforeAll(async () => {
    t = await bootApp('off');
    school = await seedSchool(t.prisma, 'VT');
    admin = await t.tokenFor(school.adminId, school.tenantId);
    const tenantId = school.tenantId;

    const person = (name: string) =>
      platform(async () => {
        const user = await t.prisma.user.create({
          data: {
            email: `vt-${name}-${Date.now()}@example.invalid`,
            passwordHash: 'x',
            firstName: name,
            emailVerified: true,
            tenantId,
          },
        });
        await t.prisma.membership.create({ data: { userId: user.id, tenantId } });
        return user.id;
      });
    memberId = await person('Director');
    const outsiderId = await person('Parent');
    const teacherId = await person('Teacher');
    await platform(async () => {
      // A teacher's role: their own polls, nothing more.
      const role = await t.prisma.role.create({
        data: { tenantId, key: 'TEACHER', name: 'Teacher' },
      });
      const perms = await t.prisma.permission.findMany({
        where: { module: 'voting', action: { in: ['view', 'create'] } },
      });
      await t.prisma.rolePermission.createMany({
        data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })),
      });
      await t.prisma.userRole.create({ data: { userId: teacherId, roleId: role.id, tenantId } });
    });
    member = await t.tokenFor(memberId, tenantId);
    outsider = await t.tokenFor(outsiderId, tenantId);
    teacher = await t.tokenFor(teacherId, tenantId);
  });
  afterAll(() => t.close());

  it('keeps a board as a voting group', async () => {
    const created = await api('POST', '/voting/groups', admin, { name: 'Board of directors' });
    expect(created.status).toBe(201);
    groupId = created.json().data.id;
    const set = await api('PUT', `/voting/groups/${groupId}/members`, admin, {
      members: [{ userId: school.adminId, title: 'Chair' }, { userId: memberId }],
    });
    expect(set.status).toBe(200);
    expect(set.json().data.members).toHaveLength(2);
    expect((await api('POST', '/voting/groups', teacher, { name: 'Mine' })).status).toBe(403);
  });

  it('drafts and publishes a secret election to the board', async () => {
    const preview = await api('POST', '/voting/electorate/preview', admin, {
      electorate: [{ type: 'group', groupId }],
    });
    expect(preview.json().data).toMatchObject({ total: 2, members: 2 });

    const draft = await api('POST', '/voting/votes', admin, {
      kind: 'ELECTION',
      title: 'Board chair 2027',
      electorate: [{ type: 'group', groupId }],
      opensAt: new Date(Date.now() - 60_000).toISOString(),
      closesAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      notify: false,
      questions: [{ title: 'Chair', choices: [{ label: 'Achieng' }, { label: 'Kamau' }] }],
    });
    expect(draft.status).toBe(201);
    voteId = draft.json().data.id;
    candidates = draft.json().data.questions[0].choices.map((c: { id: string }) => c.id);
    expect(draft.json().data.status).toBe('draft');
    // Nobody can see a draft from the voter's side.
    expect((await api('GET', `/ballots/${voteId}`, member)).status).toBe(404);

    const published = await api('POST', `/voting/votes/${voteId}/publish`, admin);
    expect(published.status).toBe(200);
    expect(published.json().data).toMatchObject({
      status: 'open',
      turnout: { eligible: 2, voted: 0 },
      results: null,
    });
    // The list is fixed: the rules can no longer change.
    const change = await api('PATCH', `/voting/votes/${voteId}`, admin, {
      electorate: [{ type: 'staff' }],
    });
    expect(change.status).toBe(409);
  });

  let receipt = '';

  it('lets each voter vote once, and only those on the list', async () => {
    const mine = await api('GET', '/ballots', member);
    expect(mine.json().data).toEqual([
      expect.objectContaining({ id: voteId, status: 'open', voted: false }),
    ]);
    expect((await api('GET', '/ballots', outsider)).json().data).toEqual([]);
    const body = {
      answers: [{ questionId: (await ballot()).questions[0].id, choiceIds: [candidates[1]] }],
    };
    expect((await api('POST', `/ballots/${voteId}`, outsider, body)).status).toBe(404);

    const two = await api('POST', `/ballots/${voteId}`, member, {
      answers: [{ questionId: body.answers[0].questionId, choiceIds: candidates }],
    });
    expect(two.status).toBe(400);

    const cast = await api('POST', `/ballots/${voteId}`, member, body);
    expect(cast.status).toBe(200);
    receipt = cast.json().data.receipt;
    expect(receipt).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect((await api('POST', `/ballots/${voteId}`, member, body)).status).toBe(409);

    // The ballot carries no voter; the voter list carries no choice.
    const stored = await platform(() => t.prisma.voteBallot.findMany({ where: { voteId } }));
    expect(stored).toEqual([
      expect.objectContaining({ choiceIds: [candidates[1]], voterId: null, receipt }),
    ]);

    const verified = await api('POST', `/ballots/${voteId}/verify`, member, {
      receipt: receipt.toLowerCase(),
    });
    expect(verified.json().data.questions).toEqual([{ title: 'Chair', choices: ['Kamau'] }]);
  });

  async function ballot(token = member) {
    return (await api('GET', `/ballots/${voteId}`, token)).json().data;
  }

  it('holds the count back until voting closes, then posts the results', async () => {
    expect((await ballot()).results).toBeNull();
    const open = (await api('GET', `/voting/votes/${voteId}`, admin)).json().data;
    expect(open).toMatchObject({ turnout: { voted: 1 }, results: null });

    const news = (await api('GET', '/news', member)).json().data;
    expect(news.map((n: { kind: string }) => n.kind)).toContain('vote-open');
    expect((await api('GET', '/news', outsider)).json().data).toEqual([]);

    const closed = await api('POST', `/voting/votes/${voteId}/close`, admin);
    expect(closed.status).toBe(200);
    expect(closed.json().data.results[0]).toMatchObject({ winners: [candidates[1]], ballots: 1 });

    const after = await ballot();
    expect(after.status).toBe('closed');
    expect(after.results.questions[0].choices).toEqual([
      expect.objectContaining({ label: 'Achieng', votes: 0 }),
      expect.objectContaining({ label: 'Kamau', votes: 1 }),
    ]);
    const posts = (await api('GET', '/news', member)).json().data;
    expect(posts[0]).toMatchObject({ kind: 'vote-results', title: 'Results: Board chair 2027' });
    expect(posts[0].body).toContain('Kamau (1 vote) is elected.');
    // The reminder that had not shown yet is gone.
    expect(posts.map((n: { kind: string }) => n.kind)).not.toContain('vote-reminder');
    expect((await api('POST', `/ballots/${voteId}`, member, { answers: [] })).status).toBe(409);
  });

  it('lets teachers hold their own polls, not elections or votes for groups they are not in', async () => {
    const base = {
      opensAt: new Date().toISOString(),
      closesAt: new Date(Date.now() + 86_400_000).toISOString(),
      questions: [
        { title: 'Staff party venue', choices: [{ label: 'Hall' }, { label: 'Garden' }] },
      ],
    };
    const election = await api('POST', '/voting/votes', teacher, {
      ...base,
      kind: 'ELECTION',
      title: 'x',
      electorate: [{ type: 'staff' }],
    });
    expect(election.status).toBe(403);
    const board = await api('POST', '/voting/votes', teacher, {
      ...base,
      kind: 'POLL',
      title: 'x',
      electorate: [{ type: 'group', groupId }],
    });
    expect(board.status).toBe(403);
    const poll = await api('POST', '/voting/votes', teacher, {
      ...base,
      kind: 'POLL',
      title: 'Staff party',
      electorate: [{ type: 'staff' }],
    });
    expect(poll.status).toBe(201);
    // Theirs to see; the election is not.
    const list = (await api('GET', '/voting/votes', teacher)).json().data;
    expect(list.map((v: { title: string }) => v.title)).toEqual(['Staff party']);
    expect((await api('GET', `/voting/votes/${voteId}`, teacher)).status).toBe(404);
  });
});
