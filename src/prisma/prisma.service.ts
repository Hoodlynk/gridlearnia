import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { DbScope, DbScopes } from './db-scope';

/**
 * off      (default) the API connects as the table owner; isolation is the
 *          application's tenantId filters alone.
 * enforce  every query also carries its DbScope to Postgres, and the API is
 *          expected to connect as `gridlearnia_app`, which row-level security
 *          applies to. Boot fails in production if the role would bypass it.
 */
export type RlsMode = 'off' | 'enforce';

export function parseRlsMode(value: string | undefined): RlsMode {
  const mode = (value ?? 'off').trim().toLowerCase();
  if (mode === 'off' || mode === '') return 'off';
  if (mode === 'enforce') return 'enforce';
  throw new Error(`DB_RLS must be "off" or "enforce", got "${value}"`);
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);
  readonly rlsMode: RlsMode = parseRlsMode(process.env.DB_RLS);

  constructor() {
    super({
      log:
        process.env.NODE_ENV === 'development'
          ? ['query', 'error', 'warn']
          : ['error'],
    });
  }

  async onModuleInit(): Promise<void> {
    const startedAt = Date.now();
    try {
      await this.$connect();
      // $connect alone doesn't guarantee the pool works — run a real query
      await this.$queryRaw`SELECT 1`;
      this.logger.log(
        `✅ Database connected to ${this.databaseHost()} (${Date.now() - startedAt}ms)`,
      );
      await this.checkRowLevelSecurity();
    } catch (error) {
      this.logger.error(
        `❌ Database connection failed for ${this.databaseHost()}`,
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }

    // Pre-open pool connections in the background: establishing a connection
    // to a remote DB costs seconds (TLS + auth), and Prisma grows the pool
    // lazily — without this, random requests pay that setup cost mid-session.
    void Promise.all(
      Array.from({ length: 4 }, () => this.$queryRaw`SELECT 1`),
    ).then(
      () => this.logger.log('🔥 Connection pool warmed'),
      () => undefined,
    );
  }

  /**
   * In enforce mode, prove the connection is actually subject to RLS: a role
   * that owns the tables, is a superuser or has BYPASSRLS ignores every
   * policy, which would make "enforce" a false sense of safety.
   */
  private async checkRowLevelSecurity(): Promise<void> {
    if (this.rlsMode !== 'enforce') {
      this.logger.log('Row-level security: off (DB_RLS) — isolation by application filters only');
      return;
    }
    const [role] = await this.$queryRaw<
      { name: string; bypass: boolean; superuser: boolean; owned: bigint }[]
    >`
      SELECT current_user AS name, r.rolbypassrls AS bypass, r.rolsuper AS superuser,
             (SELECT count(*) FROM pg_tables t
               WHERE t.schemaname = 'public' AND t.tableowner = current_user) AS owned
      FROM pg_roles r WHERE r.rolname = current_user`;
    const problem = role.superuser
      ? 'is a superuser'
      : role.bypass
        ? 'has BYPASSRLS'
        : Number(role.owned) > 0
          ? 'owns the tables'
          : null;
    if (problem) {
      const message = `DB_RLS=enforce but database role "${role.name}" ${problem}, so row-level security does not apply to it. Connect as gridlearnia_app (see docs/MULTI_TENANCY.md).`;
      if (process.env.NODE_ENV === 'production') throw new Error(message);
      this.logger.warn(message);
      return;
    }
    this.logger.log(`🔒 Row-level security enforced (role "${role.name}")`);
  }

  /** Hostname only — never log the full URL, it contains the password. */
  private databaseHost(): string {
    try {
      return new URL(process.env.DATABASE_URL ?? '').host || 'unknown-host';
    } catch {
      return 'unknown-host';
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    this.logger.log('🔌 Database disconnected');
  }
}

// ── Row-level security wiring ───────────────────────────────────────────────

const MODEL_KEYS = new Set(
  Prisma.dmmf.datamodel.models.map((m) => m.name.charAt(0).toLowerCase() + m.name.slice(1)),
);

function requireScope(): DbScope {
  const scope = DbScopes.current();
  if (!scope) {
    // Fail closed and loud: an unscoped query would otherwise just see no rows.
    throw new Error(
      'Database query outside any DbScope. Wrap background work in DbScopes.forSchool() or DbScopes.asPlatform().',
    );
  }
  return scope;
}

type BatchItem = Prisma.PrismaPromise<unknown>;

/**
 * The Nest provider. With DB_RLS=enforce it returns a PrismaService whose
 * every query runs in a transaction that first sets app.tenant_id,
 * app.user_id and app.rls_bypass (SET LOCAL semantics, so pooled connections
 * never carry one request's scope into another's).
 *
 *   prisma.model.op(...)            → BEGIN; set scope; op; COMMIT
 *   prisma.$transaction(async tx)   → scope set once at the start of the tx;
 *                                     tx is the plain client inside it
 *   prisma.$transaction([...])      → scope prepended to the batch
 *   $queryRaw / $executeRaw         → unchanged: they carry no scope, so on
 *                                     tables RLS gives them nothing
 */
export function createPrismaService(): PrismaService {
  const base = new PrismaService();
  if (base.rlsMode !== 'enforce') return base;

  const setScope = (scope: DbScope, client: Pick<PrismaClient, '$queryRaw'> = base) => {
    const s = DbScopes.settings(scope);
    return client.$queryRaw`SELECT set_config('app.tenant_id', ${s.tenantId}, true), set_config('app.user_id', ${s.userId}, true), set_config('app.rls_bypass', ${s.bypass}, true)`;
  };

  const scoped = base.$extends({
    query: {
      $allModels: {
        async $allOperations({ args, query }) {
          // Part of a batch the scope was already prepended to.
          if (DbScopes.inTransaction()) return query(args);
          const [, result] = await base.$transaction([setScope(requireScope()), query(args)]);
          return result;
        },
      },
    },
  });

  const transaction = (arg: unknown, options?: Parameters<PrismaClient['$transaction']>[1]) => {
    const scope = requireScope();
    if (typeof arg === 'function') {
      const fn = arg as (tx: Prisma.TransactionClient) => Promise<unknown>;
      // The plain (unextended) transaction client: its queries run on the
      // transaction's own connection, under the scope set here.
      return base.$transaction(async (tx) => {
        await setScope(scope, tx);
        return fn(tx);
      }, options as never);
    }
    const items = arg as BatchItem[];
    return DbScopes.withinTransaction(() =>
      scoped.$transaction([setScope(scope), ...items], options as never),
    ).then((results: unknown[]) => results.slice(1));
  };

  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === '$transaction') return transaction;
      if (typeof prop === 'string' && MODEL_KEYS.has(prop)) {
        return (scoped as unknown as Record<string, unknown>)[prop];
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}
