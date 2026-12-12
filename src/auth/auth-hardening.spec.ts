import { BadRequestException, HttpException, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { createHash } from 'crypto';
import { resolveJwtSecrets } from '../config/jwt-secrets';
import { InMemoryTokenBucketStore } from '../rate-limit/token-bucket.store';
import { AuthService } from './auth.service';
import { assertAcceptablePassword } from './password-policy';

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

describe('JWT secret validation', () => {
  const strong = (c: string) => c.repeat(48);

  it('stops a production boot on placeholder, short, missing or reused secrets', () => {
    const base = { NODE_ENV: 'production', JWT_SECRET: strong('a'), JWT_REFRESH_SECRET: strong('b'), JWT_2FA_SECRET: strong('c') };
    expect(() => resolveJwtSecrets(base)).not.toThrow();
    expect(() => resolveJwtSecrets({ ...base, JWT_SECRET: 'your-super-secret-jwt-key-change-this-in-production' })).toThrow(/placeholder/);
    expect(() => resolveJwtSecrets({ ...base, JWT_SECRET: 'short' })).toThrow(/shorter/);
    expect(() => resolveJwtSecrets({ ...base, JWT_2FA_SECRET: undefined })).toThrow(/JWT_2FA_SECRET is not set/);
    expect(() => resolveJwtSecrets({ ...base, JWT_REFRESH_SECRET: strong('a') })).toThrow(/different/);
  });

  it('only warns outside production', () => {
    expect(() => resolveJwtSecrets({ NODE_ENV: 'development', JWT_SECRET: 'x' })).not.toThrow();
  });
});

describe('password policy', () => {
  it.each(['password123', 'Password1', '12345678', 'aaaaaaaa', 'abcdefgh', 'gridlearnia1'])(
    'refuses %s',
    (pw) => expect(() => assertAcceptablePassword(pw, 'jane@school.test')).toThrow(BadRequestException),
  );

  it('refuses a password containing the email name', () => {
    expect(() => assertAcceptablePassword('janedoe-2026!', 'janedoe@school.test')).toThrow(/email/);
  });

  it('accepts a reasonable passphrase', () => {
    expect(() => assertAcceptablePassword('correct horse battery', 'jane@school.test')).not.toThrow();
  });
});

describe('AuthService hardening', () => {
  let hash: string;
  beforeAll(async () => {
    hash = await bcrypt.hash('right-password-123', 4);
  });

  function setup(userOverrides: Record<string, unknown> | null = {}) {
    const user =
      userOverrides === null
        ? null
        : {
            id: 'u1',
            email: 'jane@school.test',
            passwordHash: hash,
            isActive: true,
            lockedUntil: null,
            failedLoginAttempts: 0,
            tokenVersion: 0,
            tenant: null,
            ...userOverrides,
          };
    const prisma = {
      user: {
        findFirst: jest.fn().mockResolvedValue(user),
        update: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            failedLoginAttempts:
              typeof data.failedLoginAttempts === 'object' ? (user?.failedLoginAttempts as number) + 1 : 0,
          }),
        ),
      },
      loginTwoFactorCode: {
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({}),
        findFirst: jest.fn(),
        aggregate: jest.fn().mockResolvedValue({ _sum: { attempts: 1 } }),
      },
      // A user with no school yet: no memberships.
      membership: { findMany: jest.fn().mockResolvedValue([]) },
      passwordResetToken: { findUnique: jest.fn() },
      emailVerificationToken: { findUnique: jest.fn() },
      $transaction: jest.fn(),
    };
    const tokens = {
      signTwoFactor: jest.fn().mockResolvedValue('challenge'),
      verifyTwoFactor: jest.fn().mockResolvedValue({ sub: 'u1', portal: 'school', typ: '2fa' }),
      signAccess: jest.fn().mockResolvedValue('access'),
      issueRefresh: jest.fn().mockResolvedValue('refresh'),
    };
    const rbac = { getAccess: jest.fn().mockResolvedValue({ roles: ['TEACHER'], permissions: new Set() }) };
    const mail = {
      sendLoginCodeEmail: jest.fn().mockResolvedValue(undefined),
      sendAccountLockedEmail: jest.fn().mockResolvedValue(undefined),
    };
    const buckets = new InMemoryTokenBucketStore();
    const service = new AuthService(prisma as never, tokens as never, rbac as never, mail as never, buckets);
    return { service, prisma, tokens, mail, buckets };
  }

  const login = (service: AuthService, password: string, ip = '203.0.113.1') =>
    service.login({ email: 'jane@school.test', password } as never, ip);

  describe('sign-in', () => {
    it('gives unknown, locked and wrong-password attempts the same answer', async () => {
      const unknown = setup(null);
      await unknown.service.onModuleInit();
      const locked = setup({ lockedUntil: new Date(Date.now() + 60_000) });
      await locked.service.onModuleInit();
      const wrong = setup();
      await wrong.service.onModuleInit();

      const messages = await Promise.all(
        [
          login(unknown.service, 'whatever-123'),
          login(locked.service, 'right-password-123'),
          login(wrong.service, 'nope-nope-123'),
        ].map((p) => p.catch((e: Error) => [e.constructor.name, e.message].join(':'))),
      );
      expect(new Set(messages).size).toBe(1);
      expect(messages[0]).toBe('UnauthorizedException:Invalid email or password');
    });

    it('throttles one email+IP after 5 failures without affecting another IP', async () => {
      const { service } = setup();
      await service.onModuleInit();
      for (let i = 0; i < 5; i++) await login(service, 'wrong-pass-1').catch(() => undefined);
      await expect(login(service, 'right-password-123')).rejects.toBeInstanceOf(HttpException);
      await expect(login(service, 'right-password-123')).rejects.toMatchObject({ status: 429 });
      // The real user on another network still gets in.
      await expect(login(service, 'right-password-123', '198.51.100.7')).resolves.toMatchObject({
        twoFactorRequired: true,
      });
    });

    it('locks the account at the threshold and emails the owner', async () => {
      const { service, prisma, mail } = setup({ failedLoginAttempts: 19 });
      await service.onModuleInit();
      await expect(login(service, 'wrong-pass-1')).rejects.toBeInstanceOf(UnauthorizedException);
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ lockedUntil: expect.any(Date) }) }),
      );
      expect(mail.sendAccountLockedEmail).toHaveBeenCalledWith('jane@school.test', 15);
    });

    it('caps sign-in codes per hour', async () => {
      const { service, prisma } = setup();
      await service.onModuleInit();
      prisma.loginTwoFactorCode.count.mockResolvedValue(10);
      await expect(login(service, 'right-password-123')).rejects.toMatchObject({ status: 429 });
    });

    it('upgrades an old low-cost hash on a good login', async () => {
      const { service, prisma } = setup();
      await service.onModuleInit();
      await login(service, 'right-password-123');
      await new Promise((r) => setImmediate(r));
      const upgraded = prisma.user.update.mock.calls.find(([arg]) => arg.data.passwordHash);
      expect(upgraded).toBeDefined();
      expect(bcrypt.getRounds(upgraded![0].data.passwordHash)).toBe(12);
    });
  });

  describe('2FA verification', () => {
    const code = { id: 'c1', codeHash: sha256('123456'), attempts: 0, usedAt: null };

    it('counts the attempt atomically before comparing', async () => {
      const { service, prisma } = setup();
      prisma.loginTwoFactorCode.findFirst.mockResolvedValue(code);
      prisma.loginTwoFactorCode.updateMany.mockResolvedValueOnce({ count: 0 }); // limit already reached
      await expect(service.verifyTwoFactor('challenge', '123456')).rejects.toThrow(/Too many incorrect codes/);
      expect(prisma.loginTwoFactorCode.updateMany.mock.calls[0][0].where).toMatchObject({
        id: 'c1',
        usedAt: null,
        attempts: { lt: 5 },
      });
    });

    it('locks the account after too many wrong codes across resends', async () => {
      const { service, prisma, mail } = setup();
      prisma.loginTwoFactorCode.findFirst.mockResolvedValue(code);
      prisma.loginTwoFactorCode.aggregate.mockResolvedValue({ _sum: { attempts: 15 } });
      await expect(service.verifyTwoFactor('challenge', '000000')).rejects.toThrow(/try again later/);
      expect(mail.sendAccountLockedEmail).toHaveBeenCalled();
    });

    it('accepts the right code once', async () => {
      const { service, prisma } = setup();
      prisma.loginTwoFactorCode.findFirst.mockResolvedValue(code);
      await expect(service.verifyTwoFactor('challenge', '123456')).resolves.toMatchObject({
        accessToken: 'access',
        refreshToken: 'refresh',
      });
    });

    it('refuses a code already consumed by a concurrent request', async () => {
      const { service, prisma } = setup();
      prisma.loginTwoFactorCode.findFirst.mockResolvedValue(code);
      prisma.loginTwoFactorCode.updateMany
        .mockResolvedValueOnce({ count: 1 }) // attempt counted
        .mockResolvedValueOnce({ count: 0 }); // someone else consumed it
      await expect(service.verifyTwoFactor('challenge', '123456')).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  describe('password reset', () => {
    it('ends every session: bumps tokenVersion, revokes refresh tokens and live codes', async () => {
      const { service, prisma } = setup();
      prisma.passwordResetToken.findUnique.mockResolvedValue({
        id: 'r1',
        userId: 'u1',
        usedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user: { email: 'jane@school.test', deletedAt: null },
      });
      const tx = {
        passwordResetToken: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        user: { update: jest.fn().mockResolvedValue({}) },
        refreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
        loginTwoFactorCode: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      };
      prisma.$transaction.mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx));

      await service.resetPassword('t'.repeat(64), 'a much better passphrase');

      expect(tx.user.update.mock.calls[0][0].data.tokenVersion).toEqual({ increment: 1 });
      expect(tx.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'u1', revokedAt: null } }),
      );
      expect(tx.passwordResetToken.updateMany.mock.calls[0][0].where).toEqual({ id: 'r1', usedAt: null });
    });

    it('a reset link used concurrently only works once', async () => {
      const { service, prisma } = setup();
      prisma.passwordResetToken.findUnique.mockResolvedValue({
        id: 'r1',
        userId: 'u1',
        usedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user: { email: 'jane@school.test', deletedAt: null },
      });
      const tx = {
        passwordResetToken: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        user: { update: jest.fn() },
        refreshToken: { updateMany: jest.fn() },
        loginTwoFactorCode: { updateMany: jest.fn() },
      };
      prisma.$transaction.mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx));
      await expect(service.resetPassword('t'.repeat(64), 'a much better passphrase')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(tx.user.update).not.toHaveBeenCalled();
    });

    it('refuses a common password', async () => {
      const { service, prisma } = setup();
      prisma.passwordResetToken.findUnique.mockResolvedValue({
        id: 'r1',
        userId: 'u1',
        usedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        user: { email: 'jane@school.test', deletedAt: null },
      });
      await expect(service.resetPassword('t'.repeat(64), 'password123')).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
