-- CreateEnum
CREATE TYPE "CommentKind" AS ENUM ('SUBJECT', 'CLASS_TEACHER', 'PRINCIPAL');

-- CreateEnum
CREATE TYPE "ReportDeliveryStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED', 'NO_EMAIL');

-- CreateEnum
CREATE TYPE "TestResultRelease" AS ENUM ('IMMEDIATELY', 'AFTER_CLOSE', 'MANUAL');

-- AlterTable
ALTER TABLE "assessments" ADD COLUMN     "onlineTestId" UUID;

-- CreateTable
CREATE TABLE "comment_bank_entries" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "kind" "CommentKind" NOT NULL,
    "band" VARCHAR(30),
    "text" VARCHAR(400) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "comment_bank_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_card_remarks" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "seriesId" UUID NOT NULL,
    "enrollmentId" UUID NOT NULL,
    "classTeacherComment" VARCHAR(600),
    "principalComment" VARCHAR(600),
    "subjectComments" JSONB NOT NULL DEFAULT '{}',
    "competencies" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "report_card_remarks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_card_deliveries" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "seriesId" UUID NOT NULL,
    "enrollmentId" UUID NOT NULL,
    "email" VARCHAR(255),
    "guardianName" VARCHAR(200),
    "status" "ReportDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
    "error" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "report_card_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "online_tests" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "examPaperId" UUID NOT NULL,
    "title" VARCHAR(150) NOT NULL,
    "opensAt" TIMESTAMP(3) NOT NULL,
    "closesAt" TIMESTAMP(3) NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "shuffleQuestions" BOOLEAN NOT NULL DEFAULT true,
    "shuffleOptions" BOOLEAN NOT NULL DEFAULT true,
    "release" "TestResultRelease" NOT NULL DEFAULT 'AFTER_CLOSE',
    "releasedAt" TIMESTAMP(3),
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "online_tests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "test_attempts" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "onlineTestId" UUID NOT NULL,
    "assessmentId" UUID NOT NULL,
    "enrollmentId" UUID NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deadlineAt" TIMESTAMP(3) NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "layout" JSONB NOT NULL,
    "answers" JSONB NOT NULL DEFAULT '{}',
    "focusLosses" INTEGER NOT NULL DEFAULT 0,
    "savedAt" TIMESTAMP(3),

    CONSTRAINT "test_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "comment_bank_entries_tenantId_kind_idx" ON "comment_bank_entries"("tenantId", "kind");

-- CreateIndex
CREATE INDEX "report_card_remarks_tenantId_idx" ON "report_card_remarks"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "report_card_remarks_seriesId_enrollmentId_key" ON "report_card_remarks"("seriesId", "enrollmentId");

-- CreateIndex
CREATE INDEX "report_card_deliveries_seriesId_enrollmentId_idx" ON "report_card_deliveries"("seriesId", "enrollmentId");

-- CreateIndex
CREATE INDEX "report_card_deliveries_tenantId_idx" ON "report_card_deliveries"("tenantId");

-- CreateIndex
CREATE INDEX "online_tests_tenantId_idx" ON "online_tests"("tenantId");

-- CreateIndex
CREATE INDEX "online_tests_examPaperId_idx" ON "online_tests"("examPaperId");

-- CreateIndex
CREATE INDEX "test_attempts_tenantId_idx" ON "test_attempts"("tenantId");

-- CreateIndex
CREATE INDEX "test_attempts_assessmentId_idx" ON "test_attempts"("assessmentId");

-- CreateIndex
CREATE UNIQUE INDEX "test_attempts_onlineTestId_enrollmentId_key" ON "test_attempts"("onlineTestId", "enrollmentId");

-- CreateIndex
CREATE INDEX "assessments_onlineTestId_idx" ON "assessments"("onlineTestId");

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_onlineTestId_fkey" FOREIGN KEY ("onlineTestId") REFERENCES "online_tests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comment_bank_entries" ADD CONSTRAINT "comment_bank_entries_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_card_remarks" ADD CONSTRAINT "report_card_remarks_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_card_remarks" ADD CONSTRAINT "report_card_remarks_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "exam_series"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_card_remarks" ADD CONSTRAINT "report_card_remarks_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "enrollments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_card_deliveries" ADD CONSTRAINT "report_card_deliveries_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_card_deliveries" ADD CONSTRAINT "report_card_deliveries_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "exam_series"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_card_deliveries" ADD CONSTRAINT "report_card_deliveries_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "enrollments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "online_tests" ADD CONSTRAINT "online_tests_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "online_tests" ADD CONSTRAINT "online_tests_examPaperId_fkey" FOREIGN KEY ("examPaperId") REFERENCES "exam_papers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "test_attempts" ADD CONSTRAINT "test_attempts_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "test_attempts" ADD CONSTRAINT "test_attempts_onlineTestId_fkey" FOREIGN KEY ("onlineTestId") REFERENCES "online_tests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "test_attempts" ADD CONSTRAINT "test_attempts_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "test_attempts" ADD CONSTRAINT "test_attempts_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "enrollments"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Row-level security: every new table is scoped to its school.
-- comment_bank_entries
ALTER TABLE "comment_bank_entries" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "comment_bank_entries" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "comment_bank_entries" TO gridlearnia_app;

-- report_card_remarks
ALTER TABLE "report_card_remarks" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "report_card_remarks" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "report_card_remarks" TO gridlearnia_app;

-- report_card_deliveries
ALTER TABLE "report_card_deliveries" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "report_card_deliveries" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "report_card_deliveries" TO gridlearnia_app;

-- online_tests
ALTER TABLE "online_tests" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "online_tests" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "online_tests" TO gridlearnia_app;

-- test_attempts
ALTER TABLE "test_attempts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "test_attempts" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "test_attempts" TO gridlearnia_app;

