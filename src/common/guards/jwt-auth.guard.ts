import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Tenant, TenantStatus } from '@prisma/client';
import { DbScopes } from '../../prisma/db-scope';
import { TokenService } from '../../auth/token.service';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { JwtPayload, AuthenticatedRequest } from '../types';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Global guard: verifies the bearer token, loads the user and the school the
 * session acts in, enforces account/membership/school status, attaches both
 * to the request and narrows the request's database scope to match.
 * Routes marked with @Public() are skipped.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = this.extractBearerToken(request);
    if (!token) {
      throw new UnauthorizedException('Missing access token');
    }

    let payload: JwtPayload;
    try {
      // Pinned algorithm, issuer, audience and typ: see TokenService.
      payload = await this.tokens.verifyAccess(token);
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }

    // The school a session acts in travels in its token, and is re-checked
    // here against Membership on every request: removing someone from a
    // school (or suspending the school) takes effect immediately. A token
    // with no school acts in the user's default school if they have one, so
    // accepting an invitation or having a school approved takes effect
    // without signing in again (exactly as before memberships existed).
    const user = await this.prisma.user.findFirst({
      where: { id: payload.sub, deletedAt: null },
      include: {
        memberships: { where: { removedAt: null }, include: { tenant: true } },
      },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedException('Account is inactive');
    }

    // Revocation for stateless access tokens: a password reset or "sign out
    // everywhere" bumps tokenVersion, and every token minted before it dies
    // here instead of living out its 15 minutes.
    if (payload.ver !== user.tokenVersion) {
      throw new UnauthorizedException('Session has ended. Please sign in again.');
    }

    const { passwordHash: _passwordHash, memberships, ...profile } = user;

    let tenant: Tenant | null = null;
    const schoolId = payload.tenantId ?? user.tenantId;
    if (schoolId) {
      const membership = memberships.find((m) => m.tenantId === schoolId);
      if (!membership || !membership.isActive) {
        throw new UnauthorizedException('You no longer have access to this school');
      }
      if (
        membership.tenant.deletedAt ||
        membership.tenant.status === TenantStatus.SUSPENDED ||
        membership.tenant.status === TenantStatus.CANCELLED
      ) {
        throw new UnauthorizedException('Tenant account is not active');
      }
      tenant = membership.tenant;
    }

    // request.user.tenantId is the school this request acts in (not the
    // user's default school), so code reading it can't pick the wrong one.
    request.user = { ...profile, tenantId: tenant?.id ?? null };
    request.tenant = tenant;

    // Tell the database who is asking: from here on, with DB_RLS=enforce,
    // Postgres itself only returns this school's rows (or, for a user with
    // no school, only their own).
    DbScopes.replace(
      tenant
        ? { kind: 'school', tenantId: tenant.id, userId: user.id }
        : { kind: 'user', userId: user.id },
    );

    return true;
  }

  private extractBearerToken(request: AuthenticatedRequest): string | null {
    const header = request.headers.authorization;
    if (!header) return null;
    const [scheme, token] = header.split(' ');
    return scheme === 'Bearer' && token ? token : null;
  }
}
