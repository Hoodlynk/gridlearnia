import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InvitationStatus, Prisma, Tenant } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { DbScopes } from '../prisma/db-scope';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

/**
 * monitor  (default) limits are measured, exposed and audited when crossed,
 *          but nothing is blocked. Use it to see real usage before turning
 *          enforcement on: the stored defaults (10 users, 5 GB, 10k calls a
 *          day) may be lower than what schools already use.
 * enforce  over-limit invitations and uploads are refused (403), and API
 *          calls over the daily limit get 429.
 */
export type QuotaMode = 'monitor' | 'enforce';

export type QuotaKind = 'users' | 'storage' | 'apiCalls';

export interface SchoolUsage {
  mode: QuotaMode;
  users: { used: number; pendingInvitations: number; limit: number };
  storage: { usedBytes: number; limitBytes: number };
  apiCalls: { today: number; limit: number };
}

const GB = 1024 ** 3;
const FLUSH_INTERVAL_MS = 15_000;
const STORAGE_CACHE_MS = 5 * 60_000;

/** UTC calendar day, as stored in tenant_usage_daily.day. */
const today = (): string => new Date().toISOString().slice(0, 10);

interface DayCounter {
  day: string;
  /** Total as of the last flush (all instances). */
  flushed: number;
  /** Calls counted here since the last flush. */
  pending: number;
}

type Db = Pick<Prisma.TransactionClient, 'membership' | 'invitation' | '$queryRaw'>;

/**
 * Enforces each school's plan limits (Tenant.maxUsers, maxStorageGb,
 * maxApiCallsPerDay), so one school can't take more than its share.
 */
@Injectable()
export class QuotaService implements OnModuleDestroy {
  private readonly logger = new Logger(QuotaService.name);
  readonly mode: QuotaMode;
  private readonly calls = new Map<string, DayCounter>();
  private readonly storageCache = new Map<string, { bytes: number; at: number }>();
  /** "tenant|kind|day" already reported, so a crossing is audited once a day. */
  private readonly reported = new Set<string>();
  private readonly flushTimer: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    config: ConfigService,
  ) {
    this.mode = config.get<QuotaMode>('quotas.mode') ?? 'monitor';
    this.flushTimer = setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
    this.flushTimer.unref();
  }

  // ── Seats ────────────────────────────────────────────────────────────────

  /**
   * Before inviting (pending invitations hold a seat) and again when one is
   * accepted. Pass the transaction client on accept: the count then runs
   * under a per-school lock, so two acceptances can't both take the last seat.
   */
  async assertCanAddMember(tenantId: string, tx?: Db): Promise<void> {
    const db: Db = tx ?? this.prisma;
    if (tx) {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`seats:${tenantId}`}))`;
    }
    const [tenant, members, pending] = await Promise.all([
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { maxUsers: true } }),
      // Seats are staff seats: parent and student portal accounts hold no
      // role in the school and don't count.
      db.membership.count({
        where: { tenantId, removedAt: null, user: { userRoles: { some: { tenantId } } } },
      }),
      // On accept the invitation being redeemed is already ACCEPTED in this tx.
      tx
        ? Promise.resolve(0)
        : db.invitation.count({
            where: {
              tenantId,
              guardianId: null,
              status: InvitationStatus.PENDING,
              expiresAt: { gt: new Date() },
            },
          }),
    ]);
    const limit = tenant?.maxUsers ?? 0;
    if (members + pending + 1 > limit) {
      this.exceeded(
        tenantId,
        'users',
        `Your school's plan allows ${limit} users (${members} members, ${pending} pending invitations). Remove a member or ask GridLearnia to raise the limit.`,
        ForbiddenException,
      );
    }
  }

  // ── Storage ──────────────────────────────────────────────────────────────

  /** Before storing `incomingBytes` more for the school. */
  async assertStorageAvailable(tenantId: string, incomingBytes: number): Promise<void> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { maxStorageGb: true },
    });
    const limitBytes = (tenant?.maxStorageGb ?? 0) * GB;
    const used = await this.storageUsed(tenantId);
    if (used + incomingBytes > limitBytes) {
      this.exceeded(
        tenantId,
        'storage',
        `Your school has used ${formatGb(used)} of its ${tenant?.maxStorageGb ?? 0} GB file storage. Delete files or ask GridLearnia to raise the limit.`,
        ForbiddenException,
      );
    }
    // Count the upload straight away rather than waiting for the cache.
    this.storageCache.set(tenantId, { bytes: used + incomingBytes, at: Date.now() });
  }

  /** Forget cached usage after files are deleted. */
  storageChanged(tenantId: string): void {
    this.storageCache.delete(tenantId);
  }

  private async storageUsed(tenantId: string): Promise<number> {
    const hit = this.storageCache.get(tenantId);
    if (hit && Date.now() - hit.at < STORAGE_CACHE_MS) return hit.bytes;
    const bytes = await this.storage.usageBytes(this.storage.tenantPrefixes(tenantId));
    this.storageCache.set(tenantId, { bytes, at: Date.now() });
    return bytes;
  }

  // ── API calls ────────────────────────────────────────────────────────────

  /** Count one request for the school; throws 429 over the limit in enforce mode. */
  recordApiCall(tenant: Pick<Tenant, 'id' | 'maxApiCallsPerDay'>): void {
    const day = today();
    let counter = this.calls.get(tenant.id);
    if (!counter || counter.day !== day) {
      counter = { day, flushed: 0, pending: 0 };
      this.calls.set(tenant.id, counter);
    }
    if (counter.flushed + counter.pending >= tenant.maxApiCallsPerDay) {
      this.exceeded(
        tenant.id,
        'apiCalls',
        `Your school has reached its limit of ${tenant.maxApiCallsPerDay} requests today. It resets at midnight UTC.`,
        TooManyRequests,
      );
    }
    counter.pending += 1;
  }

  /**
   * Add this instance's counts to the shared daily totals and read the
   * totals back, so every instance enforces the same number.
   */
  async flush(): Promise<void> {
    const work = [...this.calls.entries()].filter(([, c]) => c.pending > 0);
    if (work.length === 0) return;
    await DbScopes.asPlatform('quota flush', async () => {
      for (const [tenantId, counter] of work) {
        const delta = counter.pending;
        counter.pending = 0;
        try {
          const rows = await this.prisma.$transaction(async (tx) =>
            tx.$queryRaw<{ apiCalls: number }[]>`
              INSERT INTO "tenant_usage_daily" ("tenantId", "day", "apiCalls", "updatedAt")
              VALUES (${tenantId}::uuid, ${counter.day}::date, ${delta}, now())
              ON CONFLICT ("tenantId", "day")
              DO UPDATE SET "apiCalls" = "tenant_usage_daily"."apiCalls" + EXCLUDED."apiCalls", "updatedAt" = now()
              RETURNING "apiCalls"`,
          );
          if (counter.day === today()) counter.flushed = rows[0]?.apiCalls ?? counter.flushed + delta;
        } catch (error) {
          counter.pending += delta; // try again next round
          this.logger.warn(`Usage flush failed for tenant=${tenantId}: ${(error as Error).message}`);
        }
      }
    });
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.flushTimer);
    await this.flush().catch(() => undefined);
  }

  // ── Reporting ────────────────────────────────────────────────────────────

  async usage(tenantId: string): Promise<SchoolUsage> {
    const [tenant, users, pendingInvitations, row, usedBytes] = await Promise.all([
      this.prisma.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { maxUsers: true, maxStorageGb: true, maxApiCallsPerDay: true },
      }),
      this.prisma.membership.count({
        where: { tenantId, removedAt: null, user: { userRoles: { some: { tenantId } } } },
      }),
      this.prisma.invitation.count({
        where: {
          tenantId,
          guardianId: null,
          status: InvitationStatus.PENDING,
          expiresAt: { gt: new Date() },
        },
      }),
      this.prisma.tenantUsageDaily.findUnique({
        where: { tenantId_day: { tenantId, day: new Date(`${today()}T00:00:00Z`) } },
      }),
      this.storageUsed(tenantId),
    ]);
    const local = this.calls.get(tenantId);
    const pending = local?.day === today() ? local.pending : 0;
    return {
      mode: this.mode,
      users: { used: users, pendingInvitations, limit: tenant.maxUsers },
      storage: { usedBytes, limitBytes: tenant.maxStorageGb * GB },
      apiCalls: { today: (row?.apiCalls ?? 0) + pending, limit: tenant.maxApiCallsPerDay },
    };
  }

  /** Over a limit: refuse in enforce mode; in both modes, audit once a day. */
  private exceeded(
    tenantId: string,
    kind: QuotaKind,
    message: string,
    Exception: new (message: string) => HttpException,
  ): void {
    const key = `${tenantId}|${kind}|${today()}`;
    if (!this.reported.has(key)) {
      this.reported.add(key);
      this.logger.warn(`Quota ${kind} exceeded: tenant=${tenantId} mode=${this.mode}`);
      void this.audit.record({
        action: 'QUOTA_EXCEEDED',
        tenantId,
        resourceType: 'tenant',
        resourceId: tenantId,
        metadata: { kind, mode: this.mode },
        summary: `${kind} limit reached (${this.mode === 'enforce' ? 'blocked' : 'monitoring only'})`,
      });
      if (this.reported.size > 10_000) this.reported.clear();
    }
    if (this.mode === 'enforce') {
      throw new Exception(message);
    }
  }
}

class TooManyRequests extends HttpException {
  constructor(message: string) {
    super(message, HttpStatus.TOO_MANY_REQUESTS);
  }
}

const formatGb = (bytes: number) => `${(bytes / GB).toFixed(2)} GB`;
