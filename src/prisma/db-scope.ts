import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Who the database should treat the current code as. Row-level security
 * policies (migration 20260901000001_row_level_security) read it from three
 * transaction-local settings: app.tenant_id, app.user_id, app.rls_bypass.
 *
 *   school    a signed-in user acting in one school: only that school's rows
 *   user      a signed-in user with no school (onboarding): only their own rows
 *   platform  sign-in, public pages, super-admin work, scheduled jobs:
 *             every row (the code itself must scope its queries)
 */
export type DbScope =
  | { kind: 'school'; tenantId: string; userId: string | null }
  | { kind: 'user'; userId: string }
  | { kind: 'platform'; reason: string };

interface ScopeStore {
  scope: DbScope;
  /** Set inside a transaction the scope was already applied to. */
  inTransaction: boolean;
}

const storage = new AsyncLocalStorage<ScopeStore>();

export interface ScopeSettings {
  tenantId: string;
  userId: string;
  bypass: 'on' | 'off';
}

/**
 * Prisma queries are lazy: `prisma.x.findMany()` does nothing until someone
 * calls .then(). If fn returns one unawaited, it would start after the scope
 * has ended (under the caller's scope, or none). Start it here, inside.
 */
function startInside<T>(fn: () => T): T {
  const result = fn();
  if (result && typeof (result as { then?: unknown }).then === 'function') {
    const thenable = result as unknown as PromiseLike<unknown>;
    return new Promise((resolve, reject) => thenable.then(resolve, reject)) as T;
  }
  return result;
}

export const DbScopes = {
  /** Run fn (and everything it awaits or schedules) under a scope. */
  run<T>(scope: DbScope, fn: () => T): T {
    return storage.run({ scope, inTransaction: false }, () => startInside(fn));
  },

  forSchool<T>(tenantId: string, fn: () => T, userId: string | null = null): T {
    return DbScopes.run({ kind: 'school', tenantId, userId }, fn);
  },

  /**
   * Platform scope: sees every school. Use only where the code is the access
   * check itself (token lookups, public pages, super-admin routes, jobs
   * that load their own school), and say why in `reason`.
   */
  asPlatform<T>(reason: string, fn: () => T): T {
    return DbScopes.run({ kind: 'platform', reason }, fn);
  },

  current(): DbScope | null {
    return storage.getStore()?.scope ?? null;
  },

  inTransaction(): boolean {
    return storage.getStore()?.inTransaction ?? false;
  },

  /**
   * Narrow or widen the scope of the request already running. Only the auth
   * guards call this, right after they have verified who is asking.
   */
  replace(scope: DbScope): void {
    const store = storage.getStore();
    if (!store) {
      throw new Error('No request scope to replace: is DbScopeMiddleware installed?');
    }
    store.scope = scope;
  },

  /** Mark the rest of this async call chain as inside a scoped transaction. */
  withinTransaction<T>(fn: () => T): T {
    const store = storage.getStore();
    if (!store) return fn();
    return storage.run({ scope: store.scope, inTransaction: true }, () => startInside(fn));
  },

  /** Values for the three settings the policies read. */
  settings(scope: DbScope): ScopeSettings {
    switch (scope.kind) {
      case 'school':
        return { tenantId: scope.tenantId, userId: scope.userId ?? '', bypass: 'off' };
      case 'user':
        return { tenantId: '', userId: scope.userId, bypass: 'off' };
      case 'platform':
        return { tenantId: '', userId: '', bypass: 'on' };
    }
  },
};
