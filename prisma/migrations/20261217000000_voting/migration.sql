-- CreateEnum
CREATE TYPE "VoteKind" AS ENUM ('ELECTION', 'POLL', 'MOTION');

-- CreateEnum
CREATE TYPE "VoteResultsRelease" AS ENUM ('IMMEDIATE', 'AFTER_CLOSE', 'MANUAL');

-- CreateEnum
CREATE TYPE "VoteMethod" AS ENUM ('SINGLE', 'MULTIPLE', 'YES_NO');

-- CreateEnum
CREATE TYPE "VotePassRule" AS ENUM ('SIMPLE_MAJORITY', 'TWO_THIRDS');

-- CreateTable
CREATE TABLE "votes" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "kind" "VoteKind" NOT NULL,
    "title" VARCHAR(150) NOT NULL,
    "description" VARCHAR(2000),
    "secret" BOOLEAN NOT NULL DEFAULT true,
    "release" "VoteResultsRelease" NOT NULL DEFAULT 'AFTER_CLOSE',
    "quorumPercent" INTEGER,
    "electorate" JSONB NOT NULL,
    "opensAt" TIMESTAMP(3) NOT NULL,
    "closesAt" TIMESTAMP(3) NOT NULL,
    "notify" BOOLEAN NOT NULL DEFAULT true,
    "publishedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "resultsPublishedAt" TIMESTAMP(3),
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "votes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vote_questions" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "voteId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" VARCHAR(2000),
    "method" "VoteMethod" NOT NULL DEFAULT 'SINGLE',
    "maxChoices" INTEGER NOT NULL DEFAULT 1,
    "passRule" "VotePassRule" NOT NULL DEFAULT 'SIMPLE_MAJORITY',
    "electorate" JSONB,

    CONSTRAINT "vote_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vote_choices" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "questionId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "label" VARCHAR(150) NOT NULL,
    "description" VARCHAR(2000),
    "code" VARCHAR(10),

    CONSTRAINT "vote_choices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vote_voters" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "voteId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "groupLabel" VARCHAR(150) NOT NULL,
    "questionIds" UUID[],
    "votedAt" TIMESTAMP(3),

    CONSTRAINT "vote_voters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vote_ballots" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "voteId" UUID NOT NULL,
    "questionId" UUID NOT NULL,
    "choiceIds" UUID[],
    "receipt" VARCHAR(12) NOT NULL,
    "voterId" UUID,

    CONSTRAINT "vote_ballots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voting_groups" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "voting_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voting_group_members" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "title" VARCHAR(100),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voting_group_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "school_news" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "voteId" UUID,
    "kind" VARCHAR(40) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "body" VARCHAR(4000) NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "school_news_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "votes_tenantId_opensAt_idx" ON "votes"("tenantId", "opensAt");

-- CreateIndex
CREATE INDEX "vote_questions_voteId_idx" ON "vote_questions"("voteId");

-- CreateIndex
CREATE INDEX "vote_questions_tenantId_idx" ON "vote_questions"("tenantId");

-- CreateIndex
CREATE INDEX "vote_choices_questionId_idx" ON "vote_choices"("questionId");

-- CreateIndex
CREATE INDEX "vote_choices_tenantId_idx" ON "vote_choices"("tenantId");

-- CreateIndex
CREATE INDEX "vote_voters_tenantId_idx" ON "vote_voters"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "vote_voters_voteId_userId_key" ON "vote_voters"("voteId", "userId");

-- CreateIndex
CREATE INDEX "vote_ballots_voteId_questionId_idx" ON "vote_ballots"("voteId", "questionId");

-- CreateIndex
CREATE INDEX "vote_ballots_voteId_receipt_idx" ON "vote_ballots"("voteId", "receipt");

-- CreateIndex
CREATE INDEX "vote_ballots_tenantId_idx" ON "vote_ballots"("tenantId");

-- CreateIndex
CREATE INDEX "voting_groups_tenantId_idx" ON "voting_groups"("tenantId");

-- CreateIndex
CREATE INDEX "voting_group_members_tenantId_idx" ON "voting_group_members"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "voting_group_members_groupId_userId_key" ON "voting_group_members"("groupId", "userId");

-- CreateIndex
CREATE INDEX "school_news_tenantId_publishedAt_idx" ON "school_news"("tenantId", "publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "school_news_voteId_kind_key" ON "school_news"("voteId", "kind");

-- AddForeignKey
ALTER TABLE "votes" ADD CONSTRAINT "votes_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vote_questions" ADD CONSTRAINT "vote_questions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vote_questions" ADD CONSTRAINT "vote_questions_voteId_fkey" FOREIGN KEY ("voteId") REFERENCES "votes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vote_choices" ADD CONSTRAINT "vote_choices_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vote_choices" ADD CONSTRAINT "vote_choices_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "vote_questions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vote_voters" ADD CONSTRAINT "vote_voters_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vote_voters" ADD CONSTRAINT "vote_voters_voteId_fkey" FOREIGN KEY ("voteId") REFERENCES "votes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vote_voters" ADD CONSTRAINT "vote_voters_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vote_ballots" ADD CONSTRAINT "vote_ballots_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vote_ballots" ADD CONSTRAINT "vote_ballots_voteId_fkey" FOREIGN KEY ("voteId") REFERENCES "votes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vote_ballots" ADD CONSTRAINT "vote_ballots_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "vote_questions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voting_groups" ADD CONSTRAINT "voting_groups_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voting_group_members" ADD CONSTRAINT "voting_group_members_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voting_group_members" ADD CONSTRAINT "voting_group_members_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "voting_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voting_group_members" ADD CONSTRAINT "voting_group_members_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "school_news" ADD CONSTRAINT "school_news_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "school_news" ADD CONSTRAINT "school_news_voteId_fkey" FOREIGN KEY ("voteId") REFERENCES "votes"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- Row-level security: every new table is scoped to its school.
-- votes
ALTER TABLE "votes" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "votes" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "votes" TO gridlearnia_app;

-- vote_questions
ALTER TABLE "vote_questions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "vote_questions" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "vote_questions" TO gridlearnia_app;

-- vote_choices
ALTER TABLE "vote_choices" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "vote_choices" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "vote_choices" TO gridlearnia_app;

-- vote_voters
ALTER TABLE "vote_voters" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "vote_voters" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "vote_voters" TO gridlearnia_app;

-- vote_ballots
ALTER TABLE "vote_ballots" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "vote_ballots" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "vote_ballots" TO gridlearnia_app;

-- voting_groups
ALTER TABLE "voting_groups" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "voting_groups" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "voting_groups" TO gridlearnia_app;

-- voting_group_members
ALTER TABLE "voting_group_members" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "voting_group_members" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "voting_group_members" TO gridlearnia_app;

-- school_news
ALTER TABLE "school_news" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "school_news" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "school_news" TO gridlearnia_app;

-- The voting module's permissions. Keep in sync with prisma/seed.ts.
INSERT INTO "permissions" ("id", "module", "action")
SELECT gen_random_uuid(), 'voting', a.action
FROM (VALUES ('create'), ('view'), ('update'), ('delete'), ('approve'), ('export'), ('print'), ('manage')) AS a(action)
ON CONFLICT ("module", "action") DO NOTHING;

-- Leaders run elections and board votes; other staff hold their own polls.
-- A school's own copy of a role (same key) gets the same, as the module is new.
INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "roles" r
JOIN "permissions" p ON p."module" = 'voting'
WHERE (
    r."key" IN ('SUPER_ADMIN', 'ORGANIZATION_ADMIN', 'DIRECTOR', 'PRINCIPAL', 'DEPUTY_PRINCIPAL')
    AND p."action" = 'manage'
  ) OR (
    r."key" IN ('HOD', 'TEACHER', 'CLASS_TEACHER', 'BURSAR', 'ACCOUNTANT', 'LIBRARIAN', 'NURSE',
                'STOREKEEPER', 'TRANSPORT_COORDINATOR', 'HOSTEL_WARDEN')
    AND p."action" IN ('view', 'create')
  )
ON CONFLICT DO NOTHING;
