-- Question bank and exam papers: questions per subject and level, the
-- diagrams they use, and papers built from them in sections.

-- CreateEnum
CREATE TYPE "QuestionType" AS ENUM ('MULTIPLE_CHOICE', 'TRUE_FALSE', 'SHORT_ANSWER', 'FILL_BLANK', 'STRUCTURED', 'ESSAY', 'MATCHING');

-- CreateEnum
CREATE TYPE "QuestionDifficulty" AS ENUM ('EASY', 'MEDIUM', 'HARD');

-- CreateEnum
CREATE TYPE "ExamPaperStatus" AS ENUM ('DRAFT', 'READY');

-- AlterTable
ALTER TABLE "assessments" ADD COLUMN     "examPaperId" UUID;

-- CreateTable
CREATE TABLE "questions" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subjectId" UUID NOT NULL,
    "gradeId" UUID,
    "topic" VARCHAR(150),
    "subTopic" VARCHAR(150),
    "type" "QuestionType" NOT NULL,
    "difficulty" "QuestionDifficulty" NOT NULL DEFAULT 'MEDIUM',
    "marks" DECIMAL(6,2) NOT NULL,
    "content" JSONB NOT NULL,
    "searchText" TEXT NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam_images" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "key" VARCHAR(500) NOT NULL,
    "mimeType" VARCHAR(50) NOT NULL,
    "bytes" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exam_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam_papers" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subjectId" UUID NOT NULL,
    "gradeId" UUID,
    "title" VARCHAR(150) NOT NULL,
    "paperCode" VARCHAR(30),
    "durationMinutes" INTEGER,
    "instructions" TEXT,
    "sections" JSONB NOT NULL DEFAULT '[]',
    "status" "ExamPaperStatus" NOT NULL DEFAULT 'DRAFT',
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "exam_papers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam_paper_items" (
    "id" UUID NOT NULL,
    "paperId" UUID NOT NULL,
    "questionId" UUID NOT NULL,
    "sectionId" VARCHAR(40) NOT NULL,
    "position" INTEGER NOT NULL,
    "marks" DECIMAL(6,2),

    CONSTRAINT "exam_paper_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "questions_tenantId_subjectId_idx" ON "questions"("tenantId", "subjectId");

-- CreateIndex
CREATE INDEX "questions_gradeId_idx" ON "questions"("gradeId");

-- CreateIndex
CREATE INDEX "exam_images_tenantId_idx" ON "exam_images"("tenantId");

-- CreateIndex
CREATE INDEX "exam_papers_tenantId_idx" ON "exam_papers"("tenantId");

-- CreateIndex
CREATE INDEX "exam_papers_subjectId_idx" ON "exam_papers"("subjectId");

-- CreateIndex
CREATE INDEX "exam_paper_items_questionId_idx" ON "exam_paper_items"("questionId");

-- CreateIndex
CREATE UNIQUE INDEX "exam_paper_items_paperId_questionId_key" ON "exam_paper_items"("paperId", "questionId");

-- CreateIndex
CREATE INDEX "assessments_examPaperId_idx" ON "assessments"("examPaperId");

-- AddForeignKey
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_examPaperId_fkey" FOREIGN KEY ("examPaperId") REFERENCES "exam_papers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "questions" ADD CONSTRAINT "questions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "questions" ADD CONSTRAINT "questions_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "questions" ADD CONSTRAINT "questions_gradeId_fkey" FOREIGN KEY ("gradeId") REFERENCES "grades"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_images" ADD CONSTRAINT "exam_images_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_papers" ADD CONSTRAINT "exam_papers_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_papers" ADD CONSTRAINT "exam_papers_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_papers" ADD CONSTRAINT "exam_papers_gradeId_fkey" FOREIGN KEY ("gradeId") REFERENCES "grades"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_paper_items" ADD CONSTRAINT "exam_paper_items_paperId_fkey" FOREIGN KEY ("paperId") REFERENCES "exam_papers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_paper_items" ADD CONSTRAINT "exam_paper_items_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "questions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Row-level security (scripts/rls-policies.ts)
-- questions
ALTER TABLE "questions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "questions" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "questions" TO gridlearnia_app;

-- exam_images
ALTER TABLE "exam_images" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "exam_images" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "exam_images" TO gridlearnia_app;

-- exam_papers
ALTER TABLE "exam_papers" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "exam_papers" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR "tenantId" = app_tenant_id())
  WITH CHECK (app_rls_bypass() OR "tenantId" = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON "exam_papers" TO gridlearnia_app;

-- exam_paper_items
ALTER TABLE "exam_paper_items" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "child_read" ON "exam_paper_items" AS PERMISSIVE FOR SELECT TO gridlearnia_app
  USING (app_rls_bypass() OR EXISTS (SELECT 1 FROM "exam_papers" p WHERE p."id" = "exam_paper_items"."paperId"));
CREATE POLICY "child_write" ON "exam_paper_items" AS PERMISSIVE FOR ALL TO gridlearnia_app
  USING (app_rls_bypass() OR EXISTS (SELECT 1 FROM "exam_papers" p WHERE p."id" = "exam_paper_items"."paperId" AND p."tenantId" = app_tenant_id()))
  WITH CHECK (app_rls_bypass() OR EXISTS (SELECT 1 FROM "exam_papers" p WHERE p."id" = "exam_paper_items"."paperId" AND p."tenantId" = app_tenant_id()));
GRANT SELECT, INSERT, UPDATE, DELETE ON "exam_paper_items" TO gridlearnia_app;

