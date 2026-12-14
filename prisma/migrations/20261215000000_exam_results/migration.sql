-- AlterTable
ALTER TABLE "assessments" ADD COLUMN     "seriesId" UUID;

-- CreateTable
CREATE TABLE "exam_series" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "academicYearId" UUID NOT NULL,
    "termId" UUID,
    "name" VARCHAR(100) NOT NULL,
    "startDate" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "exam_series_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "question_scores" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "assessmentId" UUID NOT NULL,
    "enrollmentId" UUID NOT NULL,
    "questionId" UUID NOT NULL,
    "score" DECIMAL(6,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "question_scores_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "exam_series_tenantId_idx" ON "exam_series"("tenantId");

-- CreateIndex
CREATE INDEX "exam_series_academicYearId_idx" ON "exam_series"("academicYearId");

-- CreateIndex
CREATE INDEX "question_scores_tenantId_idx" ON "question_scores"("tenantId");

-- CreateIndex
CREATE INDEX "question_scores_enrollmentId_idx" ON "question_scores"("enrollmentId");

-- CreateIndex
CREATE INDEX "question_scores_questionId_idx" ON "question_scores"("questionId");

-- CreateIndex
CREATE UNIQUE INDEX "question_scores_assessmentId_enrollmentId_questionId_key" ON "question_scores"("assessmentId", "enrollmentId", "questionId");

-- CreateIndex
CREATE INDEX "assessments_seriesId_idx" ON "assessments"("seriesId");

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "exam_series"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_series" ADD CONSTRAINT "exam_series_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_series" ADD CONSTRAINT "exam_series_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "academic_years"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_series" ADD CONSTRAINT "exam_series_termId_fkey" FOREIGN KEY ("termId") REFERENCES "academic_terms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_scores" ADD CONSTRAINT "question_scores_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_scores" ADD CONSTRAINT "question_scores_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_scores" ADD CONSTRAINT "question_scores_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "enrollments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "question_scores" ADD CONSTRAINT "question_scores_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "questions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- exam_series
ALTER TABLE "exam_series" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "exam_series" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "exam_series" TO gridlearnia_app;

-- question_scores
ALTER TABLE "question_scores" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "question_scores" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "question_scores" TO gridlearnia_app;

