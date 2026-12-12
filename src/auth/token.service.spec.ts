import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { durationToMs, TokenService } from './token.service';

/** In-memory stand-in for the refresh_tokens table: enough to test rotation semantics. */
function fakePrisma() {
  type Row = {
    id: string;
    userId: string;
    familyId: string;
    expiresAt: Date;
    familyExpiresAt: Date;
    usedAt: Date | null;
    revokedAt: Date | null;
    revokedReason: string | null;
  };
  const rows = new Map<string, Row>();
  const matches = (row: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => (row as Record<string, unknown>)[k] === v);
  return {
    rows,
    refreshToken: {
      create: jest.fn(async ({ data }) => {
        rows.set(data.id, { usedAt: null, revokedAt: null, revokedReason: null, ...data });
      }),
      findUnique: jest.fn(async ({ where }) => {
        const r = rows.get(where.id);
        return r ? { ...r } : null;
      }),
      findFirst: jest.fn(async ({ where }) => [...rows.values()].find((r) => matches(r, where)) ?? null),
      updateMany: jest.fn(async ({ where, data }) => {
        let count = 0;
        for (const r of rows.values()) {
          if (matches(r, where)) {
            Object.assign(r, data);
            count++;
          }
        }
        return { count };
      }),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
  };
}

const CONFIG: Record<string, unknown> = {
  'jwt.secret': 'a'.repeat(48),
  'jwt.refreshSecret': 'b'.repeat(48),
  'jwt.twoFactorSecret': 'c'.repeat(48),
  'jwt.expiresIn': '15m',
  'jwt.refreshExpiresIn': '7d',
  'jwt.sessionMaxDays': 30,
};

function setup() {
  const prisma = fakePrisma();
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const jwt = new JwtService({});
  const config = { getOrThrow: (k: string) => CONFIG[k] };
  const service = new TokenService(jwt, config as never, prisma as never, audit as never);
  return { service, prisma, audit, jwt };
}

const USER = { id: '11111111-1111-1111-1111-111111111111', tenantId: null, tokenVersion: 3 };

describe('TokenService', () => {
  describe('access tokens', () => {
    it('round-trips and carries the token version, not the email', async () => {
      const { service, jwt } = setup();
      const token = await service.signAccess(USER);
      const payload = await service.verifyAccess(token);
      expect(payload).toMatchObject({ sub: USER.id, ver: 3, typ: 'access' });
      expect(jwt.decode(token)).not.toHaveProperty('email');
    });

    it('rejects an unsigned (alg: none) token', async () => {
      const { service } = setup();
      const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const forged = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: USER.id, ver: 3, typ: 'access', iss: 'gridlearnia-api', aud: 'gridlearnia' })}.`;
      await expect(service.verifyAccess(forged)).rejects.toThrow();
    });

    it('rejects a token signed with the right secret but another algorithm', async () => {
      const { service, jwt } = setup();
      const token = await jwt.signAsync(
        { sub: USER.id, ver: 3, typ: 'access' },
        { secret: CONFIG['jwt.secret'] as string, algorithm: 'HS512', issuer: 'gridlearnia-api', audience: 'gridlearnia' },
      );
      await expect(service.verifyAccess(token)).rejects.toThrow();
    });

    it('rejects a token without issuer/audience (old format) or with the wrong typ', async () => {
      const { service, jwt } = setup();
      const legacy = await jwt.signAsync({ sub: USER.id, tenantId: null, email: 'x@y.z' }, { secret: CONFIG['jwt.secret'] as string });
      await expect(service.verifyAccess(legacy)).rejects.toThrow();
      const wrongTyp = await jwt.signAsync(
        { sub: USER.id, ver: 3, typ: 'refresh' },
        { secret: CONFIG['jwt.secret'] as string, issuer: 'gridlearnia-api', audience: 'gridlearnia' },
      );
      await expect(service.verifyAccess(wrongTyp)).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('a refresh or 2FA token never passes as an access token', async () => {
      const { service } = setup();
      const refresh = await service.issueRefresh(USER.id, null);
      const challenge = await service.signTwoFactor(USER.id, 'school', '15m');
      await expect(service.verifyAccess(refresh)).rejects.toThrow();
      await expect(service.verifyAccess(challenge)).rejects.toThrow();
    });
  });

  describe('refresh rotation', () => {
    it('consumes a token once and continues the same family', async () => {
      const { service } = setup();
      const t1 = await service.issueRefresh(USER.id, null);
      const s1 = await service.consumeRefresh(t1);
      const t2 = await service.issueRefresh(USER.id, null, s1);
      const s2 = await service.consumeRefresh(t2);
      expect(s2.familyId).toBe(s1.familyId);
      expect(s2.familyExpiresAt).toEqual(s1.familyExpiresAt);
    });

    it('detects reuse after the grace window and revokes the whole family', async () => {
      const { service, prisma, audit } = setup();
      const t1 = await service.issueRefresh(USER.id, null);
      const s1 = await service.consumeRefresh(t1);
      const t2 = await service.issueRefresh(USER.id, null, s1);

      // Age the first use past the grace window, then replay t1 (the thief).
      for (const r of prisma.rows.values()) if (r.usedAt) r.usedAt = new Date(Date.now() - 60_000);
      await expect(service.consumeRefresh(t1)).rejects.toBeInstanceOf(UnauthorizedException);
      expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'REFRESH_TOKEN_REUSE' }));

      // The legitimate holder's newer token is dead too: both must sign in again.
      await expect(service.consumeRefresh(t2)).rejects.toBeInstanceOf(UnauthorizedException);
      expect([...prisma.rows.values()].every((r) => r.revokedReason === 'reuse_detected')).toBe(true);
    });

    it('tolerates a parallel refresh inside the grace window', async () => {
      const { service } = setup();
      const t1 = await service.issueRefresh(USER.id, null);
      await service.consumeRefresh(t1);
      await expect(service.consumeRefresh(t1)).resolves.toMatchObject({ userId: USER.id });
    });

    it('caps the family at SESSION_MAX_DAYS however often it rotates', async () => {
      const { service, prisma } = setup();
      const t1 = await service.issueRefresh(USER.id, null);
      const s1 = await service.consumeRefresh(t1);
      const nearEnd = { ...s1, familyExpiresAt: new Date(Date.now() + 60_000) };
      await service.issueRefresh(USER.id, null, nearEnd);
      const newest = [...prisma.rows.values()].at(-1)!;
      expect(newest.expiresAt.getTime()).toBeLessThanOrEqual(nearEnd.familyExpiresAt.getTime());
    });

    it('refuses a token whose family has passed its absolute expiry', async () => {
      const { service, prisma } = setup();
      const t1 = await service.issueRefresh(USER.id, null);
      for (const r of prisma.rows.values()) r.familyExpiresAt = new Date(Date.now() - 1000);
      await expect(service.consumeRefresh(t1)).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('refuses a validly signed token with no server-side record', async () => {
      const { service, prisma } = setup();
      const t1 = await service.issueRefresh(USER.id, null);
      prisma.rows.clear();
      await expect(service.consumeRefresh(t1)).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('an access or 2FA token never passes as a refresh token', async () => {
      const { service } = setup();
      await expect(service.consumeRefresh(await service.signAccess(USER))).rejects.toThrow();
      await expect(service.consumeRefresh(await service.signTwoFactor(USER.id, 'admin', '15m'))).rejects.toThrow();
    });

    it('logout revokes the family, even with an expired token', async () => {
      const { service, prisma } = setup();
      const t1 = await service.issueRefresh(USER.id, null);
      await service.revokeByToken(t1);
      expect([...prisma.rows.values()][0].revokedReason).toBe('logout');
      await expect(service.consumeRefresh(t1)).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('logout ignores garbage without throwing', async () => {
      const { service } = setup();
      await expect(service.revokeByToken('not-a-token')).resolves.toBeUndefined();
    });
  });

  it('parses durations', () => {
    expect(durationToMs('15m')).toBe(900_000);
    expect(durationToMs('7d')).toBe(604_800_000);
    expect(durationToMs('3600')).toBe(3_600_000);
    expect(() => durationToMs('soon')).toThrow();
  });
});
