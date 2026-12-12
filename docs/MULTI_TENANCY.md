# Multi-tenancy in GridLearnia

A **tenant is a school** (`Tenant` row). This page records how schools are kept
apart, how to switch on the controls that ship turned off, and what is still
open. It is checked against the checklist in
[Multi-Tenant Architecture: Engineering for Vibe Coders](https://planningroom.tech/articles/multi-tenant-architecture-engineering-for-vibe-coders).

The question every change must still answer: *if a user, a background job or a
public visitor tries to reach another school's data, what stops it, and which
test proves it?*

## Model

| Decision | GridLearnia |
|---|---|
| Isolation model | Pooled: one API, one Postgres database, every school-owned row carries `tenantId` (or hangs off a parent that does). Enforced twice: by the application's filters, and by Postgres row-level security once it is switched on. |
| Membership | A person can belong to several schools (`Membership`). Roles are granted per school (`UserRole.tenantId`); only `SUPER_ADMIN` is platform-wide (`tenantId = null`). `User.tenantId` is just the **default school**, used when a session names none. |
| Session school | The school a session acts in is in the access token (`tenantId` claim) and on its refresh token. The server checks it against an active membership on **every request**. Switching is `POST /auth/switch-school`, which checks membership too. |
| Lifecycle | `TRIAL → ACTIVE → SUSPENDED / CANCELLED`, soft delete via `deletedAt`, then export and purge after a retention period. Suspended, cancelled and deleted schools can't be used (`JwtAuthGuard`), and their public page goes offline. |

## Where each control lives

| Checklist item | How it's enforced | Proof |
|---|---|---|
| **Trusted tenant context** | `JwtAuthGuard` loads the user, their memberships and the session's school **from the database** on every request. Controllers read it with `@CurrentTenant()`. No endpoint accepts a `tenantId` for the caller's own school. | `memberships.int-spec.ts`, `school-site.service.spec.ts` |
| **Database-level isolation** | Postgres row-level security on every table, scoped per transaction. See [Row-level security](#row-level-security). | `rls-coverage.int-spec.ts`, `cross-tenant.int-spec.ts` (enforce run) |
| **No lookup by bare id** | Services check ownership, **and** writes are scoped `where: { id, tenantId }`. A missed check fails with P2025, which is mapped to 404. Under RLS a policy denial (42501) is also a 404. | `cross-tenant.int-spec.ts` |
| **Tenant-aware authorization** | `PermissionsGuard` + `@RequirePermissions('module:action')`, using the caller's grants **in the session's school** (`RbacService.getAccess(userId, tenantId)`). | `cross-tenant.int-spec.ts` |
| **File storage** | Keys are built server-side under per-school prefixes (`<root>/tenants/<id>/…`, `<root>/branding/<id>/…`, `<root>/imports/<id>/…`). Clients never send a key. The bucket is private, and reads use presigned URLs. Upload routes refuse non-multipart bodies with 415. | `public-sites.service.spec.ts` |
| **Public surface allow-list** | `/public/schools/:subdomain` builds its response field by field. Unknown, unpublished and suspended schools get the same 404. | `public-sites.service.spec.ts` |
| **Caching** | Public responses read no session (`Cache-Control: public, s-maxage=60`), and authenticated ones are `no-store`. Switching school clears the frontend's whole API cache. | frontend `public-api.server.ts` |
| **Host / subdomain spoofing** | The frontend proxy derives the school from `Host`, strips any client-sent `x-gl-school`, then sets it itself. | manual curl matrix |
| **Cross-site requests** | Cookies are host-only. The proxy refuses `/api` writes whose `Origin` isn't the platform host. School pages carry a strict CSP. | |
| **Noisy neighbours** | Signed-in requests are limited per person and per school, with a per-IP ceiling. Plan limits apply per school (seats, storage, API calls a day). See [Rate limits](#rate-limits) and [Quotas](#quotas). | `quotas.int-spec.ts` |
| **Background work** | `runTenantJob` re-checks the school and pins the database scope to it. | `tenant-jobs.int-spec.ts` |
| **Offboarding** | Per-school export, undelete, purge (rows, files, accounts) and restore. | `offboarding.int-spec.ts` |
| **Observability** | Error logs include `reqId`, `tenant=<subdomain>` and `user=<id>`. Audit rows carry `tenantId`. Quota crossings are audited (`QUOTA_EXCEEDED`). | |
| **Reserved addresses** | `www`, `api`, `admin`, … can't be requested as a school subdomain. | `subdomain.spec.ts` |

## Row-level security

**What it does.** Every table has RLS enabled, with policies for the
`gridlearnia_app` role (migration `20260901000001_row_level_security`).
Policies read three per-transaction settings:

| Setting | Meaning |
|---|---|
| `app.tenant_id` | The school a query is for. |
| `app.user_id` | The person, for rows that are theirs rather than a school's (their user row, their tokens). |
| `app.rls_bypass` | `on` only in platform scope (super admins, sign-in, membership checks). |

Policies by kind of table:

- **School tables** (`tenantId` required): `tenantId = app_tenant_id()`.
- **Shared catalogs** (roles, curricula, subjects, grading schemes): read your own rows and the system rows (`tenantId` null); write only your own.
- **Child tables without `tenantId`** (grading bands, terms, role permissions, …): checked through the parent row.
- **`users`**: yourself, or members of the current school.
- **`tenants`**: only the current school's row. Insert and delete need platform scope.

The policies are generated from the Prisma schema by `scripts/rls-policies.ts`,
which **fails on a table it doesn't know**.

**How the scope is set.** `src/prisma/db-scope.ts` keeps the scope in
AsyncLocalStorage:

1. Every request starts in platform scope (a Fastify hook).
2. `JwtAuthGuard` narrows it to `school` (or `user`, for someone with no school).
3. `SuperAdminGuard` widens it back to platform, only after its check passes.
4. Code that legitimately reads across schools says so with `DbScopes.asPlatform('reason', fn)`.

With `DB_RLS=enforce`, `PrismaService` runs each query as
`$transaction([set_config(...), query])`. Interactive transactions set the
scope once at the start. A query outside any scope throws, so nothing runs
unscoped by accident. The settings are transaction-local, which is what makes
this safe behind Supabase's transaction pooler.

**Switching it on** (per environment; nothing changes until all steps are done):

1. Run the migrations. They create `gridlearnia_app` as `NOLOGIN`, with table privileges, sequence privileges and the policies.
2. Give the role a login. Use a long random password kept in the secret store, not in a file:
   `ALTER ROLE gridlearnia_app LOGIN PASSWORD '…';`
3. Point `DATABASE_URL` (the runtime pool) at that role. On the Supabase pooler the user name is `gridlearnia_app.<project-ref>`. Keep `DIRECT_URL` on the owner role: migrations need it.
4. Set `DB_RLS=enforce` and deploy. In production the API **refuses to start** if the role can bypass the policies (superuser, `BYPASSRLS`, or owner of the tables).
5. Watch logs for `row-level security` warnings, which show up as 404s. The cross-tenant suite found none, but real traffic is broader.

Rollback: set `DB_RLS=off` and point `DATABASE_URL` back at the owner.

**Cost.** In enforce mode a lone query becomes a two-statement transaction: one
extra round trip, under a millisecond inside the same region. Batch and
interactive transactions pay it once.

**Adding a table.** Add it to `scripts/rls-policies.ts` if it isn't a plain
`tenantId` table. Generate the SQL with `npx tsx scripts/rls-policies.ts <table>`
and put it in the table's migration. `rls-coverage.int-spec.ts` fails until the
table has a policy.

## Memberships and switching school

- `memberships (userId, tenantId, isActive, removedAt)`. The migration gave every existing user with a school a membership; users who had left got `removedAt`.
- **Invitations** may go to people who already belong to another school. Accepting adds a membership, and someone with no school also gets it as their default. The frontend then switches the session to the new school.
- **Removing someone from a school** ends their membership, deletes that school's role grants and revokes that school's sessions. Their account and their other schools are untouched. Their next request in that school gets 401. Removal no longer deletes the account.
- **Profile edits by a school admin** are refused (403) for people who also belong to another school: one school must not rename a teacher at another.
- **Frontend.** The account menu lists the person's schools when there is more than one (`/api/auth/switch-school` → `POST /auth/switch-school`). The response's `schools` comes from `/auth/me`.

## Rate limits

- Requests without a session: per IP (`RATE_LIMIT_MAX_REQUESTS`), tighter on sign-in routes.
- Signed-in requests: per person (`RATE_LIMIT_USER_MAX_REQUESTS`, default 300 per window) and per school (`RATE_LIMIT_SCHOOL_MAX_REQUESTS`, 6000). A loose per-IP ceiling (`RATE_LIMIT_AUTHENTICATED_IP_MAX_REQUESTS`, 3000) still applies, since a school's staff often share one IP.
- `TRUST_PROXY` must be set to the real hop count in production, or clients can pick their own IP. In production the API warns at startup when it is unset.

## Quotas

Plan limits per school: `Tenant.maxUsers`, `maxStorageGb` and `maxApiCallsPerDay`.

| Limit | What counts | Checked when |
|---|---|---|
| Seats | Active memberships plus pending invitations | Inviting someone, and again on acceptance (under a per-school lock) |
| Storage | Bytes under the school's prefixes, cached for 5 minutes | Before every upload |
| API calls | Calls counted in memory and flushed every 15 s to `tenant_usage_daily`, so all instances share one total | Every request (`TenantQuotaGuard`) |

- `TENANT_QUOTAS=monitor` (default) measures, audits (`QUOTA_EXCEEDED`, once a day per school and limit) and reports, but blocks nothing.
- `TENANT_QUOTAS=enforce` refuses with 403 (seats, storage) or 429 (API calls).

Start in monitor mode: the stored defaults (10 users, 5 GB, 10 000 calls a day)
may be below what schools already use. Check `GET /platform/tenants/:id/usage`
and raise limits first.

## Background jobs

Any work for a school that runs outside the request that asked for it goes
through `runTenantJob(prisma, tenantId, label, work)`. It:

- re-checks that the school exists and is active, and skips the job otherwise;
- pins the database scope to that school, so under RLS the job can't touch another school's rows even if it was handed their ids.

Timetable generation uses it. A future queue must carry `tenantId` in the
message and call `runTenantJob` in the worker.

## Offboarding

| Step | Endpoint (SUPER_ADMIN) | Notes |
|---|---|---|
| Soft delete | `DELETE /platform/tenants/:id` | Status `CANCELLED`, `deletedAt` set; the school stops working at once. |
| Undo | `POST /platform/tenants/:id/undelete` | Comes back `SUSPENDED`; reactivate deliberately. |
| Export | `POST /platform/tenants/:id/export` | Everything the school owns as gzipped NDJSON, read in one consistent snapshot. Stored under `<root>/offboarding-exports/<id>/`, outside the school's own folders, and returned as a short-lived download link. Password hashes and tokens are not exported. |
| Purge | `POST /platform/tenants/:id/purge` `{ confirmSubdomain }` | Only for a school deleted at least `TENANT_RETENTION_DAYS` (30) ago **and** exported since then, with the subdomain typed. Deletes its files, every row, and the accounts of people who belonged to no other school (never platform admins). The audit trail is kept. |
| Restore | `POST /platform/tenants/restore` `{ exportKey }` | Rebuilds a purged school from its export, keeping every id, in one transaction. People with an existing account keep it; the rest get accounts with no usable password and must use "forgot password". The school comes back `SUSPENDED`. Refused if the id, subdomain or name is taken. |

The tables covered are derived from the Prisma schema (`school-data.ts`), and
an unclassified new model fails at startup. The integration test checks that
export → purge → restore gives back exactly what was there and leaves other
schools untouched.

## Tests

```
npm run test:integration
```

This starts a throwaway in-memory Postgres (PGlite) and applies the real
migrations. It never uses `DATABASE_URL` or `.env`.

| Suite | Checks |
|---|---|
| `cross-tenant` | Seeds two schools with one row in every table, generated from the schema. School A's admin, who has every permission, aims every route that takes an id at school B: nothing of B may come back, change, or get linked. Runs with and without RLS, and A's own requests must answer the same both ways. |
| `rls-coverage` | Every table has RLS and a policy. Below the HTTP layer, per table, a school can't read, insert into or delete another school's rows, and can still insert into its own. |
| `memberships` | Two-school person, switching, removal, null-school tokens. |
| `quotas` | Seats, storage and API calls, in monitor and enforce mode, across instances. |
| `offboarding` | Purge safeguards, purge, restore round trip, undelete. |
| `tenant-jobs` | `runTenantJob` scope and skip. |
| `migration-backfill` | The memberships migration on old-shape data. No schema drift. |

## Still open

- **Child tables rely on their parent.** Tables without `tenantId` (grading bands, terms, role permissions, …) are protected through an `EXISTS` on the parent row. That is correct, but costs a join on each read. Add `tenantId` to them if any becomes hot.
- **Per-instance counters.** Rate-limit buckets live in memory per instance. Quota API-call counts are shared, but only every 15 s. With many instances, either can overshoot briefly. Move to Redis if that matters.
- **Restore needs the same system rows.** An export holds the school's own rows. Restoring into a different environment needs the same system roles, curricula and permissions.
- **Restored people reset passwords.** Password hashes are deliberately not exported.
- **Storage export.** The export covers database rows, not files. Copy the school's storage prefixes separately before a purge if files must be kept.

## School landing pages

- Data: `school_sites` (one row per school), edited at **Dashboard → Settings → School website**.
- Admin API: `GET/PATCH /api/v1/tenants/me/site`, `POST/DELETE /api/v1/tenants/me/site/hero` (`school-settings:view` / `school-settings:update`).
- Public API: `GET /api/v1/public/schools/:subdomain`, `GET /api/v1/public/schools/:subdomain/assets/(logo|hero)`.
- Frontend: `https://<subdomain>.<NEXT_PUBLIC_ROOT_DOMAIN>` (needs wildcard DNS + TLS), or `/sites/<subdomain>` with `NEXT_PUBLIC_SCHOOL_SITE_MODE=path`.
- A page is live only when `published = true` **and** the school is `ACTIVE`/`TRIAL` and not deleted.
