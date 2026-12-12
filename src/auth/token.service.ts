import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService, JwtSignOptions, JwtVerifyOptions } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import { AuditService } from '../audit/audit.service';
import { JwtPayload } from '../common/types';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Every token the API mints is signed and checked here, so the rules live in
 * one place (RFC 8725, OWASP JWT cheat sheet):
 *  - one algorithm, pinned on verify (no `alg` games), HS256;
 *  - issuer + audience + an explicit `typ`, and a different secret per token
 *    kind, so an access, refresh and 2FA token can never stand in for another;
 *  - access tokens carry the user's `tokenVersion` (checked per request);
 *  - refresh tokens are tracked server-side and rotated on every use, with
 *    reuse detection and family revocation (RFC 9700).
 */
export const TOKEN_ISSUER = 'gridlearnia-api';
export const TOKEN_AUDIENCE = 'gridlearnia';
const ALGORITHM = 'HS256' as const;

/** A replay inside this window is two tabs refreshing at once, not theft. */
const REUSE_GRACE_MS = 10_000;

export type TwoFactorPortal = 'school' | 'admin';

export interface RefreshPayload {
  sub: string;
  jti: string;
  fam: string;
  typ: 'refresh';
}

export interface TwoFactorTokenPayload {
  sub: string;
  portal: TwoFactorPortal;
  typ: '2fa';
}

export interface SessionFamily {
  familyId: string;
  familyExpiresAt: Date;
}

/** A consumed refresh token: who, which sign-in, and which school it acts in. */
export interface RefreshSession extends SessionFamily {
  userId: string;
  tenantId: string | null;
}

/** '15m', '7d', '12h', '30s' or plain seconds → milliseconds. */
export function durationToMs(value: string): number {
  const match = /^(\d+)\s*([smhd]?)$/.exec(value.trim());
  if (!match) throw new Error(`Invalid duration: ${value}`);
  const n = Number(match[1]);
  const unit = { '': 1000, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2]]!;
  return n * unit;
}

@Injectable()
export class TokenService {
  private readonly logger = new Logger(TokenService.name);

  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ── Access tokens ─────────────────────────────────────────────────────────

  signAccess(user: { id: string; tenantId: string | null; tokenVersion: number }) {
    const payload: JwtPayload = {
      sub: user.id,
      tenantId: user.tenantId,
      ver: user.tokenVersion,
      typ: 'access',
    };
    return this.jwt.signAsync(payload, {
      ...this.signOptions(this.secret('secret')),
      expiresIn: this.config.getOrThrow<string>('jwt.expiresIn') as JwtSignOptions['expiresIn'],
    });
  }

  /** Throws UnauthorizedException for anything but a valid, current-format access token. */
  async verifyAccess(token: string): Promise<JwtPayload> {
    const payload = await this.verify<JwtPayload>(token, this.secret('secret'));
    if (payload.typ !== 'access' || typeof payload.ver !== 'number' || !payload.sub) {
      throw new UnauthorizedException('Invalid or expired access token');
    }
    return payload;
  }

  // ── 2FA challenge tokens ──────────────────────────────────────────────────

  signTwoFactor(userId: string, portal: TwoFactorPortal, expiresIn: string) {
    const payload: TwoFactorTokenPayload = { sub: userId, portal, typ: '2fa' };
    return this.jwt.signAsync(payload, {
      ...this.signOptions(this.secret('twoFactorSecret')),
      expiresIn: expiresIn as JwtSignOptions['expiresIn'],
    });
  }

  async verifyTwoFactor(token: string): Promise<TwoFactorTokenPayload> {
    let payload: TwoFactorTokenPayload;
    try {
      payload = await this.verify<TwoFactorTokenPayload>(token, this.secret('twoFactorSecret'));
    } catch {
      throw new UnauthorizedException('Your sign-in session has expired. Please sign in again.');
    }
    if (payload.typ !== '2fa' || (payload.portal !== 'school' && payload.portal !== 'admin')) {
      throw new UnauthorizedException('Invalid sign-in session');
    }
    return payload;
  }

  // ── Refresh tokens: rotation with reuse detection ─────────────────────────

  /**
   * Issue a refresh token. Without `family` this starts a new sign-in (a new
   * family, capped at SESSION_MAX_DAYS); with it, the token continues that
   * sign-in and inherits its absolute expiry. `tenantId` is the school the
   * session acts in; switching school starts a new family.
   */
  async issueRefresh(
    userId: string,
    tenantId: string | null,
    family?: SessionFamily,
  ): Promise<string> {
    const now = Date.now();
    const familyId = family?.familyId ?? randomUUID();
    const familyExpiresAt =
      family?.familyExpiresAt ??
      new Date(now + this.config.getOrThrow<number>('jwt.sessionMaxDays') * 86_400_000);
    const slidingMs = durationToMs(this.config.getOrThrow<string>('jwt.refreshExpiresIn'));
    const expiresAt = new Date(Math.min(now + slidingMs, familyExpiresAt.getTime()));
    const id = randomUUID();

    if (!family) {
      // Housekeeping on each new sign-in: drop this user's long-dead rows.
      // Kept for a day past expiry so a late replay is still recognised.
      void this.prisma.refreshToken
        .deleteMany({ where: { userId, familyExpiresAt: { lt: new Date(now - 86_400_000) } } })
        .catch(() => undefined);
    }

    await this.prisma.refreshToken.create({
      data: { id, userId, tenantId, familyId, expiresAt, familyExpiresAt },
    });

    const payload: RefreshPayload = { sub: userId, jti: id, fam: familyId, typ: 'refresh' };
    return this.jwt.signAsync(payload, {
      ...this.signOptions(this.secret('refreshSecret')),
      expiresIn: Math.max(1, Math.floor((expiresAt.getTime() - now) / 1000)),
    });
  }

  /**
   * Consume a refresh token. Returns the user and family to issue the next
   * token in. A token presented a second time, outside the grace window,
   * means two parties hold it: the whole family is revoked so neither the
   * thief nor the victim's copy works any more, and the user signs in again.
   */
  async consumeRefresh(token: string): Promise<RefreshSession> {
    const invalid = () => new UnauthorizedException('Invalid refresh token');

    let payload: RefreshPayload;
    try {
      payload = await this.verify<RefreshPayload>(token, this.secret('refreshSecret'));
    } catch {
      throw invalid();
    }
    if (payload.typ !== 'refresh' || !payload.jti || !payload.fam) throw invalid();

    const row = await this.prisma.refreshToken.findUnique({ where: { id: payload.jti } });
    if (!row || row.userId !== payload.sub || row.familyId !== payload.fam) throw invalid();
    if (row.revokedAt || row.familyExpiresAt < new Date()) throw invalid();

    // Atomic: of two concurrent requests with the same token, exactly one
    // flips usedAt; the other sees count 0.
    const { count } = await this.prisma.refreshToken.updateMany({
      where: { id: row.id, usedAt: null, revokedAt: null },
      data: { usedAt: new Date() },
    });

    if (count === 0) {
      const current = await this.prisma.refreshToken.findUnique({ where: { id: row.id } });
      const withinGrace =
        !!current?.usedAt &&
        !current.revokedAt &&
        Date.now() - current.usedAt.getTime() < REUSE_GRACE_MS;
      if (!withinGrace) {
        await this.revokeFamily(row.familyId, 'reuse_detected');
        this.logger.warn(`Refresh token reuse detected: user=${row.userId} family=${row.familyId}`);
        void this.audit.record({
          action: 'REFRESH_TOKEN_REUSE',
          actorId: row.userId,
          resourceType: 'session',
          resourceId: row.familyId,
          summary: 'A used refresh token was presented again; the session was revoked',
        });
        throw invalid();
      }
    }

    return {
      userId: row.userId,
      tenantId: row.tenantId,
      familyId: row.familyId,
      familyExpiresAt: row.familyExpiresAt,
    };
  }

  /** Logout: end the sign-in this token belongs to. Never reveals anything. */
  async revokeByToken(token: string, expectedUserId?: string): Promise<void> {
    try {
      const payload = await this.verify<RefreshPayload>(token, this.secret('refreshSecret'), {
        ignoreExpiration: true,
      });
      if (expectedUserId && payload.sub !== expectedUserId) return;
      if (payload.typ === 'refresh' && payload.fam) {
        const row = await this.prisma.refreshToken.findFirst({
          where: { familyId: payload.fam, userId: payload.sub },
          select: { id: true },
        });
        if (row) await this.revokeFamily(payload.fam, 'logout');
      }
    } catch {
      /* an invalid token has nothing to revoke */
    }
  }

  revokeFamily(familyId: string, reason: string) {
    return this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
  }

  revokeAllForUser(userId: string, reason: string) {
    return this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
  }

  // ── internals ────────────────────────────────────────────────────────────

  private secret(key: 'secret' | 'refreshSecret' | 'twoFactorSecret'): string {
    return this.config.getOrThrow<string>(`jwt.${key}`);
  }

  private signOptions(secret: string): JwtSignOptions {
    return { secret, algorithm: ALGORITHM, issuer: TOKEN_ISSUER, audience: TOKEN_AUDIENCE };
  }

  private verify<T extends object>(
    token: string,
    secret: string,
    extra: Partial<JwtVerifyOptions> = {},
  ): Promise<T> {
    return this.jwt.verifyAsync<T>(token, {
      secret,
      algorithms: [ALGORITHM],
      issuer: TOKEN_ISSUER,
      audience: TOKEN_AUDIENCE,
      ...extra,
    });
  }
}
