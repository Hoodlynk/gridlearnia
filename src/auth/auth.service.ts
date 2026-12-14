import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { Tenant, TenantStatus, User } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'crypto';
import { MailService } from '../mail/mail.service';
import { DbScopes } from '../prisma/db-scope';
import { PrismaService } from '../prisma/prisma.service';
import { TokenBucketStore } from '../rate-limit/token-bucket.store';
import { RbacService } from '../rbac/rbac.service';
import { LoginDto, StudentLoginDto } from './dto/login.dto';
import { isStudentEmail } from '../common/student-account';
import { RegisterDto } from './dto/register.dto';
import { assertAcceptablePassword, BCRYPT_ROUNDS } from './password-policy';
import { SessionFamily, TokenService, TwoFactorPortal } from './token.service';

// ── Sign-in throttling ─────────────────────────────────────────────────────
// Two layers, so that a guesser is stopped without handing them a lever to
// lock real users out:
//  1. per (email, IP): 5 failures, refilling over 15 minutes. Stops a single
//     source guessing at one account; other IPs (the real user) are unaffected.
//  2. per account: 20 failures from anywhere locks the account for 15 minutes
//     and emails the owner. Stops distributed guessing; costly to abuse.
const PAIR_FAILURES = 5;
const PAIR_WINDOW_SECONDS = 15 * 60;
const ACCOUNT_LOCK_THRESHOLD = 20;
const LOCK_DURATION_MS = 15 * 60 * 1000;
const LOCK_MINUTES = LOCK_DURATION_MS / 60_000;

const VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
// Reset links gate account takeover, so they live much shorter than
// verification links. Keep in sync with the copy in the reset email template.
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

// Email 2FA codes: short-lived, few guesses each, few codes per hour, and a
// per-account ceiling on wrong codes (NIST SP 800-63B: verifiers SHALL limit
// failed attempts). The challenge token outlives the code slightly so a
// resent code still fits inside the same challenge.
const TWO_FACTOR_CODE_TTL_MINUTES = 10;
const TWO_FACTOR_CODE_TTL_MS = TWO_FACTOR_CODE_TTL_MINUTES * 60 * 1000;
const TWO_FACTOR_MAX_ATTEMPTS = 5;
const TWO_FACTOR_MAX_CODES_PER_HOUR = 10;
const TWO_FACTOR_ACCOUNT_FAILURE_LIMIT = 15;
const TWO_FACTOR_CHALLENGE_TTL = '15m';
const HOUR_MS = 60 * 60 * 1000;

// One message for every credential failure, including unknown and locked
// accounts, so the response never reveals whether an email is registered.
const INVALID_CREDENTIALS = 'Invalid email or password';
const INVALID_STUDENT_CREDENTIALS = 'That school code, admission number and password do not match';
/** Students share computers and type slowly: lock after 10 wrong passwords in a row. */
const STUDENT_LOCK_THRESHOLD = 10;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** Constant-time comparison of two hex digests. */
const sameDigest = (a: string, b: string): boolean => {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
};

// Show just enough of the address for the user to know where the code went.
const maskEmail = (email: string): string => {
  const [local, domain] = email.split('@');
  return `${local.slice(0, 2)}***@${domain}`;
};

const isTenantBlocked = (tenant: Tenant | null): boolean =>
  !!tenant &&
  (!!tenant.deletedAt ||
    tenant.status === TenantStatus.SUSPENDED ||
    tenant.status === TenantStatus.CANCELLED);

/** Step-1 login response: no tokens yet, a code is in the user's inbox. */
export interface TwoFactorChallenge {
  twoFactorRequired: true;
  challengeToken: string;
  /** Masked: safe to show in the UI ("code sent to ja***@…"). */
  email: string;
  expiresInMinutes: number;
}

export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  user: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
    roles: string[];
  };
  tenant: SchoolSummary | null;
  /** Every school this user can switch to (POST /auth/switch-school). */
  schools: SchoolSummary[];
}

export interface SchoolSummary {
  id: string;
  name: string;
  subdomain: string;
}

const toSummary = (tenant: Tenant): SchoolSummary => ({
  id: tenant.id,
  name: tenant.name,
  subdomain: tenant.subdomain,
});

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  /** Compared against when the email is unknown, so both paths cost one bcrypt. */
  private dummyHash = '';

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly rbacService: RbacService,
    private readonly mailService: MailService,
    private readonly buckets: TokenBucketStore,
  ) {}

  async onModuleInit() {
    this.dummyHash = await bcrypt.hash(randomBytes(16).toString('hex'), BCRYPT_ROUNDS);
  }

  /**
   * Platform-level registration: creates a user with no school and no roles
   * (⇒ empty permission set). Users get a school by requesting one
   * (SUPER_ADMIN approval) or accepting an invitation.
   */
  async register(dto: RegisterDto): Promise<AuthResponse> {
    const existing = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });
    if (existing) {
      // Sign-up has to say so for the flow to work at all. The controller's
      // tight rate limit is what keeps this from being a bulk email oracle.
      throw new ConflictException('Email already registered');
    }

    assertAcceptablePassword(dto.password, dto.email);
    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);

    const user = await this.prisma.user.create({
      data: {
        email: dto.email,
        passwordHash,
        firstName: dto.firstName,
        lastName: dto.lastName,
      },
    });

    this.logger.log(`New platform user registered: ${user.id}`);

    // Fire-and-forget: registration never fails because email delivery did.
    void this.issueAndSendVerification(user.id, user.email);

    return this.buildAuthResponse(user, null);
  }

  /** Consume a verification link token and mark the account verified. */
  async verifyEmail(token: string) {
    const record = await this.prisma.emailVerificationToken.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: true },
    });
    if (!record || record.usedAt || record.expiresAt < new Date() || record.user.deletedAt) {
      throw new BadRequestException('Invalid or expired verification link');
    }

    await this.prisma.$transaction(async (tx) => {
      // Single use even under concurrent clicks: only one request flips usedAt.
      const { count } = await tx.emailVerificationToken.updateMany({
        where: { id: record.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (count !== 1) throw new BadRequestException('Invalid or expired verification link');
      await tx.user.update({
        where: { id: record.userId },
        data: { emailVerified: true, emailVerifiedAt: new Date() },
      });
    });

    this.logger.log(`Email verified: user=${record.userId}`);
    return { verified: true, email: record.user.email };
  }

  /** Re-send the verification email; previous unused links stop working. */
  async resendVerification(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    if (user.emailVerified) {
      throw new BadRequestException('Email is already verified');
    }

    await this.prisma.emailVerificationToken.deleteMany({
      where: { userId, usedAt: null },
    });
    await this.issueAndSendVerification(userId, user.email);
    return { sent: true };
  }

  private async issueAndSendVerification(userId: string, email: string): Promise<void> {
    try {
      const token = randomBytes(32).toString('hex');
      await this.prisma.emailVerificationToken.create({
        data: {
          userId,
          tokenHash: sha256(token),
          expiresAt: new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS),
        },
      });
      await this.mailService.sendVerificationEmail(email, token);
    } catch (error) {
      this.logger.error(
        `Could not issue verification email for user=${userId}: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  /**
   * Issue a password reset link. Always answers generically: whether the
   * email exists, is soft-deleted, or the send fails, the caller learns
   * nothing about account existence.
   */
  async forgotPassword(email: string) {
    const user = await this.prisma.user.findFirst({
      where: { email, deletedAt: null },
    });

    if (user && !isStudentEmail(user.email)) {
      // Fire-and-forget: the response must not vary with delivery outcome.
      void this.issueAndSendPasswordReset(user.id, user.email);
    }

    return { sent: true };
  }

  private async issueAndSendPasswordReset(userId: string, email: string): Promise<void> {
    try {
      // Previous unused links stop working: only the newest reset is live.
      await this.prisma.passwordResetToken.deleteMany({
        where: { userId, usedAt: null },
      });
      const token = randomBytes(32).toString('hex');
      await this.prisma.passwordResetToken.create({
        data: {
          userId,
          tokenHash: sha256(token),
          expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
        },
      });
      await this.mailService.sendPasswordResetEmail(email, token);
    } catch (error) {
      this.logger.error(
        `Could not issue password reset email for user=${userId}: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  /**
   * Consume a reset link token and set the new password. A reset is how a
   * user recovers from a compromise, so it also ends every session: all
   * refresh tokens are revoked and tokenVersion is bumped, which invalidates
   * every access token already issued.
   */
  async resetPassword(token: string, password: string) {
    const record = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: true },
    });
    if (!record || record.usedAt || record.expiresAt < new Date() || record.user.deletedAt) {
      throw new BadRequestException('Invalid or expired reset link');
    }

    assertAcceptablePassword(password, record.user.email);
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.passwordResetToken.updateMany({
        where: { id: record.id, usedAt: null },
        data: { usedAt: now },
      });
      if (count !== 1) throw new BadRequestException('Invalid or expired reset link');

      await tx.user.update({
        where: { id: record.userId },
        // A successful reset proves control of the mailbox: clear any
        // lockout so the user can sign in immediately.
        data: {
          passwordHash,
          failedLoginAttempts: 0,
          lockedUntil: null,
          tokenVersion: { increment: 1 },
        },
      });
      await tx.refreshToken.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: now, revokedReason: 'password_reset' },
      });
      await tx.loginTwoFactorCode.updateMany({
        where: { userId: record.userId, usedAt: null },
        data: { expiresAt: now },
      });
    });

    this.logger.log(`Password reset, all sessions revoked: user=${record.userId}`);
    return { reset: true };
  }

  /**
   * School-app login, step 1. SUPER_ADMIN accounts are refused here; the
   * backend itself enforces the console split, the frontends never have to.
   * Valid credentials don't mint tokens: they email a 6-digit code and
   * return a challenge for /auth/2fa/verify.
   */
  async login(dto: LoginDto, ip?: string): Promise<TwoFactorChallenge> {
    const { user, roles } = await this.authenticate(dto, ip);
    if (roles.includes('SUPER_ADMIN')) {
      // Same answer as a wrong password: the school app never confirms that
      // an email belongs to a platform administrator.
      this.logger.warn(`School app login denied for platform admin account: user=${user.id} ip=${ip ?? 'unknown'}`);
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    return this.issueTwoFactorChallenge(user, 'school', ip);
  }

  /**
   * Dedicated platform-console login, step 1: same credential flow, but the
   * backend itself refuses non-SUPER_ADMIN accounts. Ends with an emailed
   * 2FA code, like the school login.
   */
  async adminLogin(dto: LoginDto, ip?: string): Promise<TwoFactorChallenge> {
    const { user, roles } = await this.authenticate(dto, ip);
    if (!roles.includes('SUPER_ADMIN')) {
      this.logger.warn(`Admin console login denied for non-admin account: user=${user.id} ip=${ip ?? 'unknown'}`);
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    return this.issueTwoFactorChallenge(user, 'admin', ip);
  }

  /**
   * Shared credential check for both logins. Every failure (unknown email,
   * locked account, wrong password) returns the same message after the same
   * amount of work, so responses don't reveal which emails are registered.
   */
  private async authenticate(
    dto: LoginDto,
    ip?: string,
  ): Promise<{ user: User; roles: string[] }> {
    const pairKey = `login-fail:${dto.email.toLowerCase()}:${ip ?? 'unknown'}`;
    const refill = PAIR_FAILURES / PAIR_WINDOW_SECONDS;

    // Peek (cost 0) at this email+IP's failure budget before doing any work.
    const budget = await this.buckets.consume(pairKey, PAIR_FAILURES, refill, 0);
    if (budget.remaining < 1) {
      throw new HttpException(
        'Too many sign-in attempts. Please wait a few minutes or reset your password.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const recordFailure = () => this.buckets.consume(pairKey, PAIR_FAILURES, refill, 1);

    const found = await this.prisma.user.findFirst({
      where: { email: dto.email, deletedAt: null },
    });
    // Student accounts sign in with their school and admission number only.
    const user = found && !isStudentEmail(found.email) ? found : null;

    if (!user || (user.lockedUntil && user.lockedUntil > new Date())) {
      await bcrypt.compare(dto.password, this.dummyHash);
      await recordFailure();
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    const isPasswordValid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!isPasswordValid) {
      await recordFailure();
      await this.recordAccountFailure(user);
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    // Past this point the caller has proven the password, so specific
    // reasons are safe to give.
    if (!user.isActive) {
      throw new UnauthorizedException('Account is inactive');
    }
    // Throws if the user belongs to schools but can use none of them.
    await this.sessionSchool(user, user.tenantId);

    // Correct password clears the account counter. Hashes from before the
    // cost increase are upgraded transparently on the next good login.
    const upgrade =
      bcrypt.getRounds(user.passwordHash) < BCRYPT_ROUNDS
        ? { passwordHash: await bcrypt.hash(dto.password, BCRYPT_ROUNDS) }
        : {};
    void this.prisma.user
      .update({
        where: { id: user.id },
        data: { failedLoginAttempts: 0, lockedUntil: null, ...upgrade },
      })
      .catch((error) =>
        this.logger.error(
          `Failed to reset lockout counter for user=${user.id}`,
          error instanceof Error ? error.stack : String(error),
        ),
      );

    // Platform grants only: decides which console (school / admin) may be used.
    const { roles } = await this.rbacService.getAccess(user.id, null);
    return { user, roles };
  }

  /**
   * Student sign-in: school code + admission number + the password the school
   * handed out. No emailed code (students have no email); the school can
   * reset the password at any time. Every failure gives the same answer.
   */
  async studentLogin(dto: StudentLoginDto, ip?: string): Promise<AuthResponse> {
    const school = dto.school.trim().toLowerCase();
    const admission = dto.admissionNumber.trim();
    const pairKey = `student-login-fail:${school}:${admission.toLowerCase()}:${ip ?? 'unknown'}`;
    const refill = PAIR_FAILURES / PAIR_WINDOW_SECONDS;
    const budget = await this.buckets.consume(pairKey, PAIR_FAILURES, refill, 0);
    if (budget.remaining < 1) {
      throw new HttpException(
        'Too many sign-in attempts. Wait a few minutes, or ask your teacher for a new password.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const refuse = async (): Promise<never> => {
      await this.buckets.consume(pairKey, PAIR_FAILURES, refill, 1);
      throw new UnauthorizedException(INVALID_STUDENT_CREDENTIALS);
    };

    const found = await DbScopes.asPlatform('student login', async () => {
      const tenant = await this.prisma.tenant.findFirst({
        where: { subdomain: school, deletedAt: null },
      });
      if (!tenant || isTenantBlocked(tenant)) return null;
      const student = await this.prisma.student.findFirst({
        where: {
          tenantId: tenant.id,
          deletedAt: null,
          admissionNumber: { equals: admission, mode: 'insensitive' },
          userId: { not: null },
        },
        select: { user: true },
      });
      return student?.user ? { tenant, user: student.user } : null;
    });

    const user = found?.user;
    if (!found || !user || user.deletedAt || !isStudentEmail(user.email)) {
      await bcrypt.compare(dto.password, this.dummyHash);
      return refuse();
    }
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await bcrypt.compare(dto.password, this.dummyHash);
      return refuse();
    }
    if (!(await bcrypt.compare(dto.password, user.passwordHash))) {
      // Lock the account after repeated failures; no email to send.
      const updated = await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginAttempts: { increment: 1 } },
        select: { failedLoginAttempts: true },
      });
      if (updated.failedLoginAttempts >= STUDENT_LOCK_THRESHOLD) {
        await this.prisma.user.update({
          where: { id: user.id },
          data: { lockedUntil: new Date(Date.now() + LOCK_DURATION_MS), failedLoginAttempts: 0 },
        });
        this.logger.warn(`Student account locked for ${LOCK_MINUTES}m: user=${user.id}`);
      }
      return refuse();
    }
    if (!user.isActive) {
      throw new UnauthorizedException('Your login has been turned off. Ask your teacher.');
    }
    const usable = await this.usableSchools(user.id);
    const tenant = usable.find((t) => t.id === found.tenant.id);
    if (!tenant) throw new UnauthorizedException(INVALID_STUDENT_CREDENTIALS);

    void this.prisma.user
      .update({
        where: { id: user.id },
        data: { failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: new Date(), lastLoginIp: ip ?? null },
      })
      .catch((error) =>
        this.logger.error(
          `Failed to record student login for user=${user.id}`,
          error instanceof Error ? error.stack : String(error),
        ),
      );
    this.logger.log(`Student logged in: user=${user.id} (${tenant.subdomain}) ip=${ip ?? 'unknown'}`);
    return this.buildAuthResponse(user, tenant, undefined, usable);
  }

  /** Account-wide failure counter; locks and notifies at the threshold. */
  private async recordAccountFailure(user: User): Promise<void> {
    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginAttempts: { increment: 1 } },
      select: { failedLoginAttempts: true },
    });
    if (updated.failedLoginAttempts >= ACCOUNT_LOCK_THRESHOLD) {
      await this.lockAccount(user, 'password');
    }
  }

  private async lockAccount(user: User, reason: 'password' | '2fa'): Promise<void> {
    await this.prisma.user.update({
      where: { id: user.id },
      data: { lockedUntil: new Date(Date.now() + LOCK_DURATION_MS), failedLoginAttempts: 0 },
    });
    this.logger.warn(`Account locked for ${LOCK_MINUTES}m after repeated ${reason} failures: user=${user.id}`);
    void this.mailService.sendAccountLockedEmail(user.email, LOCK_MINUTES);
  }

  /**
   * Step 1 → 2 bridge: persist a hashed 6-digit code, email it, and hand the
   * client a challenge token that /auth/2fa/verify will accept together with
   * the code. Signed with its own secret so it can never pass for an access
   * or refresh token.
   */
  private async issueTwoFactorChallenge(
    user: User,
    portal: TwoFactorPortal,
    ip?: string,
  ): Promise<TwoFactorChallenge> {
    const now = new Date();
    const recent = await this.prisma.loginTwoFactorCode.count({
      where: { userId: user.id, createdAt: { gte: new Date(now.getTime() - HOUR_MS) } },
    });
    if (recent >= TWO_FACTOR_MAX_CODES_PER_HOUR) {
      throw new HttpException(
        'Too many sign-in codes requested. Please wait a while before trying again.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // Only the newest code is live. Older ones are expired, not deleted, so
    // they still count towards the hourly caps above and below.
    await this.prisma.loginTwoFactorCode.updateMany({
      where: { userId: user.id, usedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });

    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    await this.prisma.loginTwoFactorCode.create({
      data: {
        userId: user.id,
        codeHash: sha256(code),
        expiresAt: new Date(now.getTime() + TWO_FACTOR_CODE_TTL_MS),
      },
    });

    // Fire-and-forget: MailService swallows delivery errors; the user can
    // always hit resend.
    void this.mailService.sendLoginCodeEmail(user.email, code, TWO_FACTOR_CODE_TTL_MINUTES);

    const challengeToken = await this.tokens.signTwoFactor(user.id, portal, TWO_FACTOR_CHALLENGE_TTL);

    this.logger.log(`2FA code issued: user=${user.id} portal=${portal} ip=${ip ?? 'unknown'}`);

    return {
      twoFactorRequired: true,
      challengeToken,
      email: maskEmail(user.email),
      expiresInMinutes: TWO_FACTOR_CODE_TTL_MINUTES,
    };
  }

  /**
   * Step 2: exchange challenge token + emailed code for real tokens. Re-runs
   * the account/tenant/role gates: the account may have changed between the
   * password check and now.
   */
  async verifyTwoFactor(challengeToken: string, code: string, ip?: string): Promise<AuthResponse> {
    const payload = await this.tokens.verifyTwoFactor(challengeToken);

    const user = await this.prisma.user.findFirst({
      where: { id: payload.sub, deletedAt: null },
    });
    if (!user || !user.isActive || (user.lockedUntil && user.lockedUntil > new Date())) {
      throw new UnauthorizedException('Invalid or expired sign-in session');
    }
    const school = await this.sessionSchool(user, user.tenantId);

    const record = await this.prisma.loginTwoFactorCode.findFirst({
      where: { userId: user.id, usedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!record) {
      throw new UnauthorizedException('The code has expired. Request a new one.');
    }

    // Count the attempt BEFORE comparing, atomically: parallel guesses can't
    // all slip in under the limit the way a read-then-increment would allow.
    const attempt = await this.prisma.loginTwoFactorCode.updateMany({
      where: { id: record.id, usedAt: null, attempts: { lt: TWO_FACTOR_MAX_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
    if (attempt.count !== 1) {
      throw new UnauthorizedException('Too many incorrect codes. Sign in again to get a new code.');
    }

    if (!/^\d{6}$/.test(code) || !sameDigest(record.codeHash, sha256(code))) {
      const failures = await this.prisma.loginTwoFactorCode.aggregate({
        where: {
          userId: user.id,
          usedAt: null,
          createdAt: { gte: new Date(Date.now() - HOUR_MS) },
        },
        _sum: { attempts: true },
      });
      if ((failures._sum.attempts ?? 0) >= TWO_FACTOR_ACCOUNT_FAILURE_LIMIT) {
        await this.prisma.loginTwoFactorCode.updateMany({
          where: { userId: user.id, usedAt: null },
          data: { expiresAt: new Date() },
        });
        await this.lockAccount(user, '2fa');
        throw new UnauthorizedException('Too many incorrect codes. Please try again later.');
      }
      throw new UnauthorizedException('Incorrect code');
    }

    const consumed = await this.prisma.loginTwoFactorCode.updateMany({
      where: { id: record.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (consumed.count !== 1) {
      throw new UnauthorizedException('Invalid or expired sign-in session');
    }

    // Same console split as step 1: a challenge from one door can't open
    // the other, even if roles changed in between.
    const { roles } = await this.rbacService.getAccess(user.id, null);
    const wrongDoor =
      (payload.portal === 'admin' && !roles.includes('SUPER_ADMIN')) ||
      (payload.portal === 'school' && roles.includes('SUPER_ADMIN'));
    if (wrongDoor) {
      this.logger.warn(`2FA login denied, account no longer fits the ${payload.portal} portal: user=${user.id}`);
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    void this.prisma.user
      .update({
        where: { id: user.id },
        data: { lastLoginAt: new Date(), lastLoginIp: ip ?? null },
      })
      .catch((error) =>
        this.logger.error(
          `Failed to record login bookkeeping for user=${user.id}`,
          error instanceof Error ? error.stack : String(error),
        ),
      );

    this.logger.log(
      `User logged in (2FA): user=${user.id}${school ? ` (${school.subdomain})` : ' (platform)'} ip=${ip ?? 'unknown'}`,
    );

    // The admin console is platform-only: its sessions never act in a school.
    return this.buildAuthResponse(user, payload.portal === 'admin' ? null : school);
  }

  /** Re-send the login code for a live challenge; the old code stops working. */
  async resendTwoFactor(challengeToken: string): Promise<{ sent: true }> {
    const payload = await this.tokens.verifyTwoFactor(challengeToken);

    const user = await this.prisma.user.findFirst({
      where: { id: payload.sub, deletedAt: null, isActive: true },
    });
    if (!user || (user.lockedUntil && user.lockedUntil > new Date())) {
      throw new UnauthorizedException('Invalid or expired sign-in session');
    }

    await this.issueTwoFactorChallenge(user, payload.portal);
    return { sent: true };
  }

  /**
   * Rotate: the presented refresh token is consumed and a new one issued in
   * the same sign-in (family). See TokenService.consumeRefresh for reuse
   * detection. The account and school are re-checked on every refresh.
   */
  async refreshToken(refreshToken: string): Promise<AuthResponse> {
    const session = await this.tokens.consumeRefresh(refreshToken);

    const user = await this.prisma.user.findFirst({
      where: { id: session.userId, deletedAt: null, isActive: true },
    });
    if (!user) {
      await this.tokens.revokeFamily(session.familyId, 'account_inactive');
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (session.tenantId) {
      // The session stays in its school, and only while it may still use it.
      const schools = await this.usableSchools(user.id);
      const school = schools.find((t) => t.id === session.tenantId);
      if (!school) {
        await this.tokens.revokeFamily(session.familyId, 'school_access_ended');
        throw new UnauthorizedException('Invalid refresh token');
      }
      return this.buildAuthResponse(user, school, session, schools);
    }

    // A session with no school (new account, admin console) stays that way,
    // unless the user has since joined a school (accepted an invitation, had
    // their school approved): then it moves into their default school.
    const { roles } = await this.rbacService.getAccess(user.id, null);
    const school = roles.includes('SUPER_ADMIN')
      ? null
      : await this.sessionSchool(user, user.tenantId).catch(() => null);
    return this.buildAuthResponse(user, school, school ? undefined : session);
  }

  /** Sign out this device: revoke the sign-in the refresh token belongs to. */
  async logout(refreshToken: string): Promise<{ loggedOut: true }> {
    await this.tokens.revokeByToken(refreshToken);
    return { loggedOut: true };
  }

  /** Sign out every device: revoke all refresh tokens and all access tokens. */
  async logoutEverywhere(userId: string): Promise<{ loggedOut: true }> {
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { tokenVersion: { increment: 1 } },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'logout_all' },
      }),
    ]);
    this.logger.log(`Signed out everywhere: user=${userId}`);
    return { loggedOut: true };
  }

  /**
   * Move this sign-in to another of the user's schools. Starts a new session
   * family for that school and ends the old one (when its refresh token is
   * given), so a session never carries one school's tokens into another.
   */
  async switchSchool(
    userId: string,
    tenantId: string,
    refreshToken?: string,
  ): Promise<AuthResponse> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null, isActive: true },
    });
    if (!user) {
      throw new UnauthorizedException('Account is inactive');
    }
    const schools = await this.usableSchools(user.id);
    const school = schools.find((t) => t.id === tenantId);
    if (!school) {
      // Same answer for "no such school" and "not your school".
      throw new ForbiddenException('You are not a member of that school');
    }

    if (refreshToken) {
      await this.tokens.revokeByToken(refreshToken, user.id);
    }
    // Remember the choice: the next sign-in lands in this school.
    await this.prisma.user.update({
      where: { id: user.id },
      data: { tenantId: school.id },
    });

    this.logger.log(`School switched: user=${user.id} → ${school.subdomain}`);
    return this.buildAuthResponse({ ...user, tenantId: school.id }, school, undefined, schools);
  }

  /** Schools the user can act in right now, for /auth/me and the switcher. */
  async listSchools(userId: string): Promise<SchoolSummary[]> {
    return (await this.usableSchools(userId)).map(toSummary);
  }

  /**
   * Schools the user may act in now: an active, not-removed membership in a
   * school that is not suspended, cancelled or deleted. Reads across schools
   * by design (it *is* the membership check), hence platform scope.
   */
  private usableSchools(userId: string): Promise<Tenant[]> {
    return DbScopes.asPlatform('membership check', async () => {
      const memberships = await this.prisma.membership.findMany({
        where: { userId, isActive: true, removedAt: null },
        include: { tenant: true },
        orderBy: { createdAt: 'asc' },
      });
      return memberships.map((m) => m.tenant).filter((t) => !isTenantBlocked(t));
    });
  }

  /**
   * The school a new sign-in acts in: the preferred (default) school if
   * usable, else the first usable one, else none (a user who has not joined a
   * school yet). A user who belongs to schools but can use none of them is
   * refused, as before memberships existed.
   */
  private async sessionSchool(user: User, preferred: string | null): Promise<Tenant | null> {
    const usable = await this.usableSchools(user.id);
    if (usable.length > 0) {
      return usable.find((t) => t.id === preferred) ?? usable[0];
    }
    const memberships = await DbScopes.asPlatform('membership check', () =>
      this.prisma.membership.findMany({
        where: { userId: user.id, removedAt: null },
        include: { tenant: true },
      }),
    );
    if (memberships.length === 0) return null;
    if (memberships.every((m) => isTenantBlocked(m.tenant))) {
      throw new UnauthorizedException('Tenant account is not active');
    }
    throw new UnauthorizedException('Your access to this school has been deactivated');
  }

  private async buildAuthResponse(
    user: User,
    tenant: Tenant | null,
    session?: SessionFamily,
    knownSchools?: Tenant[],
  ): Promise<AuthResponse> {
    // Slim token: permissions are resolved server-side per request, so role
    // changes/revocations take effect without waiting for token expiry.
    const [accessToken, refreshToken, access, schools] = await Promise.all([
      this.tokens.signAccess({
        id: user.id,
        tenantId: tenant?.id ?? null,
        tokenVersion: user.tokenVersion,
      }),
      this.tokens.issueRefresh(user.id, tenant?.id ?? null, session),
      this.rbacService.getAccess(user.id, tenant?.id ?? null),
      knownSchools ?? this.usableSchools(user.id),
    ]);

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        roles: access.roles,
      },
      tenant: tenant ? toSummary(tenant) : null,
      schools: schools.map(toSummary),
    };
  }
}
