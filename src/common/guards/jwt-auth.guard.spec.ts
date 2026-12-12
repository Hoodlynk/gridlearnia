import { UnauthorizedException } from '@nestjs/common';
import { DbScopes } from '../../prisma/db-scope';
import { JwtAuthGuard } from './jwt-auth.guard';

/** Access tokens die as soon as tokenVersion moves (password reset, sign out everywhere). */
describe('JwtAuthGuard', () => {
  function run(tokenVer: number, userVer: number) {
    const request: Record<string, unknown> = { headers: { authorization: 'Bearer t' } };
    const context = {
      getHandler: () => undefined,
      getClass: () => undefined,
      switchToHttp: () => ({ getRequest: () => request }),
    };
    const reflector = { getAllAndOverride: () => false };
    const tokens = { verifyAccess: jest.fn().mockResolvedValue({ sub: 'u1', ver: tokenVer, typ: 'access' }) };
    const prisma = {
      user: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'u1',
          isActive: true,
          tokenVersion: userVer,
          passwordHash: 'h',
          tenantId: null,
          memberships: [],
        }),
      },
    };
    const guard = new JwtAuthGuard(reflector as never, tokens as never, prisma as never);
    // As in the app: each request starts in its own (platform) database scope.
    const result = DbScopes.asPlatform('test request', () => guard.canActivate(context as never));
    return { result, request };
  }

  it('accepts a token minted at the current version and strips the hash', async () => {
    const { result, request } = run(2, 2);
    await expect(result).resolves.toBe(true);
    expect(request.user).not.toHaveProperty('passwordHash');
  });

  it('rejects a token minted before a password reset or sign-out-everywhere', async () => {
    await expect(run(1, 2).result).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
