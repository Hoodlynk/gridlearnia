/**
 * One person, two schools: the session's school is chosen by the server
 * from the person's memberships, switching is verified, and losing a
 * membership ends access to that school at once (not at token expiry).
 * Runs with row-level security enforced under the application role.
 */
import { TokenService } from '../../src/auth/token.service';
import { DbScopes } from '../../src/prisma/db-scope';
import { bootApp, TestApp, useAppRole } from './support/app';
import { SeededSchool, seedSchool } from './support/seed';

describe('people in more than one school', () => {
  let t: TestApp;
  let a: SeededSchool;
  let b: SeededSchool;
  let c: SeededSchool;
  /** A's admin, also a member (admin) of B. */
  let person: string;
  let tokens: TokenService;

  const me = async (token: string) => t.request('GET', '/api/v1/auth/me', token);
  const platform = <T>(fn: () => Promise<T>) => DbScopes.asPlatform('test', fn);

  beforeAll(async () => {
    t = await bootApp('enforce');
    tokens = t.app.get(TokenService);
    [a, b, c] = [await seedSchool(t.prisma, 'A'), await seedSchool(t.prisma, 'B'), await seedSchool(t.prisma, 'C')];
    person = a.adminId;
    await platform(async () => {
      await t.prisma.membership.create({ data: { userId: person, tenantId: b.tenantId } });
      await t.prisma.userRole.create({
        data: { userId: person, roleId: b.rows.get('Role')!.id as string, tenantId: b.tenantId },
      });
    });
  });
  beforeEach(() => useAppRole(t.prisma, true));
  afterEach(() => useAppRole(t.prisma, false).catch(() => undefined));
  afterAll(() => t?.close());

  it('lists both schools and acts in the one the token names', async () => {
    const inA = (await me(await t.tokenFor(person, a.tenantId))).json().data;
    expect(inA.tenant.id).toBe(a.tenantId);
    expect(inA.schools.map((s: { id: string }) => s.id).sort()).toEqual([a.tenantId, b.tenantId].sort());

    const inB = (await me(await t.tokenFor(person, b.tenantId))).json().data;
    expect(inB.tenant.id).toBe(b.tenantId);
  });

  it('a token naming a school the person is not in is refused', async () => {
    const response = await me(await t.tokenFor(person, c.tenantId));
    expect(response.status).toBe(401);
  });

  it('a token with no school falls back to the default school', async () => {
    const response = (await me(await t.tokenFor(person, null))).json().data;
    expect(response.tenant.id).toBe(a.tenantId);
  });

  it('switching school checks membership, rotates the session and remembers the choice', async () => {
    const access = await t.tokenFor(person, a.tenantId);
    const refresh = await platform(() => tokens.issueRefresh(person, a.tenantId));

    const refused = await t.request('POST', '/api/v1/auth/switch-school', access, { tenantId: c.tenantId });
    expect(refused.status).toBe(403);

    const switched = await t.request('POST', '/api/v1/auth/switch-school', access, {
      tenantId: b.tenantId,
      refreshToken: refresh,
    });
    expect(switched.status).toBe(200);
    const session = switched.json().data;
    expect(session.tenant.id).toBe(b.tenantId);
    expect((await me(session.accessToken)).json().data.tenant.id).toBe(b.tenantId);

    // The A session's refresh token is spent; the new one continues in B.
    expect((await t.request('POST', '/api/v1/auth/refresh', undefined, { refreshToken: refresh })).status).toBe(401);
    const renewed = await t.request('POST', '/api/v1/auth/refresh', undefined, { refreshToken: session.refreshToken });
    expect(renewed.status).toBe(200);
    expect(renewed.json().data.tenant.id).toBe(b.tenantId);

    const user = await platform(() => t.prisma.user.findUniqueOrThrow({ where: { id: person } }));
    expect(user.tenantId).toBe(b.tenantId);
  });

  it("B's admin sees the person in B's user list, A's other data stays invisible", async () => {
    const list = (await t.request('GET', '/api/v1/users', await t.tokenFor(b.adminId, b.tenantId))).json();
    const text = JSON.stringify(list);
    expect(text).toContain(person);
    expect(text).not.toContain(a.marker + ' School');
  });

  it("removal from B ends the person's B access at once and keeps A", async () => {
    const inB = await t.tokenFor(person, b.tenantId);
    const bRefresh = await platform(() => tokens.issueRefresh(person, b.tenantId));
    const inA = await t.tokenFor(person, a.tenantId);

    const removed = await t.request('DELETE', `/api/v1/users/${person}`, await t.tokenFor(b.adminId, b.tenantId));
    expect(removed.status).toBe(200);

    expect((await me(inB)).status).toBe(401);
    expect((await t.request('POST', '/api/v1/auth/refresh', undefined, { refreshToken: bRefresh })).status).toBe(401);
    const stillA = await me(inA);
    expect(stillA.status).toBe(200);
    expect(stillA.json().data.schools.map((s: { id: string }) => s.id)).toEqual([a.tenantId]);

    // The account itself survives; B's grants are gone; the default moved back to A.
    const user = await platform(() =>
      t.prisma.user.findUniqueOrThrow({ where: { id: person }, include: { userRoles: true } }),
    );
    expect(user.deletedAt).toBeNull();
    expect(user.tenantId).toBe(a.tenantId);
    expect(user.userRoles.filter((r) => r.tenantId === b.tenantId)).toEqual([]);

    // And B's admin no longer sees them.
    const list = await t.request('GET', `/api/v1/users/${person}`, await t.tokenFor(b.adminId, b.tenantId));
    expect(list.status).toBe(404);
  });

  it("a school admin can't edit the profile of a person who also belongs to another school", async () => {
    await platform(async () => {
      await t.prisma.membership.update({
        where: { userId_tenantId: { userId: person, tenantId: b.tenantId } },
        data: { removedAt: null, isActive: true },
      });
    });
    const response = await t.request('PATCH', `/api/v1/users/${person}`, await t.tokenFor(b.adminId, b.tenantId), {
      firstName: 'Changed',
    });
    expect(response.status).toBe(403);
  });
});
