import { Tenant, User } from '@prisma/client';
import { FastifyRequest } from 'fastify';

/** Access token claims (see auth/token.service.ts). No email: tokens are readable by anyone holding them. */
export interface JwtPayload {
  sub: string; // user id
  tenantId: string | null;
  /** Must equal users.tokenVersion; bumping it revokes every access token. */
  ver: number;
  typ: 'access';
}

export type SafeUser = Omit<User, 'passwordHash'>;

export interface AuthenticatedRequest extends FastifyRequest {
  user: SafeUser;
  // null for platform-level users who have not joined/created a school yet.
  // Routes marked @RequireTenant() are guaranteed a non-null tenant.
  tenant: Tenant | null;
}
