-- Multi-school users: Membership + per-school role grants + per-session school.
-- Every statement below either adds structure or backfills it from the
-- existing one-school-per-user data, so behaviour is unchanged on deploy:
-- each user is a member of the school they already had, with the roles they
-- already had, and live sessions keep acting in that school.

-- ── Memberships ────────────────────────────────────────────────────────────
CREATE TABLE "memberships" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "removedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "memberships_tenantId_idx" ON "memberships"("tenantId");
CREATE UNIQUE INDEX "memberships_userId_tenantId_key" ON "memberships"("userId", "tenantId");
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: today's users.tenantId is the one school each user belongs to.
-- users.isActive was set by school admins, so it is copied to the membership
-- (and left on the user too: nobody gains access through this migration).
-- Users a school deleted become removed members, so the school still sees
-- their name on the records they created.
INSERT INTO "memberships" ("id", "userId", "tenantId", "isActive", "removedAt", "createdAt", "updatedAt")
SELECT gen_random_uuid(), u."id", u."tenantId", u."isActive" AND u."deletedAt" IS NULL, u."deletedAt", u."createdAt", CURRENT_TIMESTAMP
FROM "users" u
WHERE u."tenantId" IS NOT NULL;

-- Deleting a school must never delete a person who may belong elsewhere.
ALTER TABLE "users" DROP CONSTRAINT "users_tenantId_fkey";
ALTER TABLE "users" ADD CONSTRAINT "users_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── Role grants are per school ─────────────────────────────────────────────
ALTER TABLE "user_roles" DROP CONSTRAINT "user_roles_pkey";
ALTER TABLE "user_roles" ADD COLUMN "id" UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE "user_roles" ALTER COLUMN "id" DROP DEFAULT;
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_pkey" PRIMARY KEY ("id");
ALTER TABLE "user_roles" ADD COLUMN "tenantId" UUID;

-- A school-owned role belongs to its school; a system role was granted in
-- the user's (only) school; SUPER_ADMIN is the one platform-wide grant.
UPDATE "user_roles" ur
SET "tenantId" = COALESCE(r."tenantId", CASE WHEN r."key" = 'SUPER_ADMIN' THEN NULL ELSE u."tenantId" END)
FROM "roles" r, "users" u
WHERE r."id" = ur."roleId" AND u."id" = ur."userId";

CREATE INDEX "user_roles_tenantId_idx" ON "user_roles"("tenantId");
CREATE UNIQUE INDEX "user_roles_userId_roleId_tenantId_key" ON "user_roles"("userId", "roleId", "tenantId");
-- NULLs are distinct in a unique index, so platform grants get their own.
CREATE UNIQUE INDEX "user_roles_platform_grant_key" ON "user_roles"("userId", "roleId") WHERE "tenantId" IS NULL;
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Sessions remember the school they act in ───────────────────────────────
ALTER TABLE "refresh_tokens" ADD COLUMN "tenantId" UUID;
UPDATE "refresh_tokens" rt SET "tenantId" = u."tenantId" FROM "users" u WHERE u."id" = rt."userId";
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── One profile per person per school ──────────────────────────────────────
DROP INDEX "guardians_userId_key";
DROP INDEX "staff_userId_key";
DROP INDEX "students_userId_key";
CREATE UNIQUE INDEX "guardians_tenantId_userId_key" ON "guardians"("tenantId", "userId");
CREATE UNIQUE INDEX "staff_tenantId_userId_key" ON "staff"("tenantId", "userId");
CREATE UNIQUE INDEX "students_tenantId_userId_key" ON "students"("tenantId", "userId");

-- ── Per-school daily API usage (Tenant.maxApiCallsPerDay) ──────────────────
CREATE TABLE "tenant_usage_daily" (
    "tenantId" UUID NOT NULL,
    "day" DATE NOT NULL,
    "apiCalls" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tenant_usage_daily_pkey" PRIMARY KEY ("tenantId","day")
);
ALTER TABLE "tenant_usage_daily" ADD CONSTRAINT "tenant_usage_daily_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
