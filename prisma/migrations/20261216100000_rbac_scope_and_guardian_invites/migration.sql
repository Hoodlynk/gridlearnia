-- RBAC v2: role scope (teaching roles reach only their own classes), school
-- roles (description, based-on, version, archive), guardian invitations.
-- Row-level security on roles / user_roles / invitations is unchanged: the
-- existing policies already cover school-owned roles.

-- CreateEnum
CREATE TYPE "RoleScope" AS ENUM ('SCHOOL', 'TEACHING');

-- AlterTable
ALTER TABLE "invitations" ADD COLUMN     "guardianId" UUID;

-- AlterTable
ALTER TABLE "roles" ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "basedOn" VARCHAR(50),
ADD COLUMN     "createdById" UUID,
ADD COLUMN     "description" VARCHAR(200),
ADD COLUMN     "scope" "RoleScope" NOT NULL DEFAULT 'SCHOOL',
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- CreateIndex
CREATE INDEX "invitations_guardianId_idx" ON "invitations"("guardianId");

-- AddForeignKey
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_guardianId_fkey" FOREIGN KEY ("guardianId") REFERENCES "guardians"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Seeded teaching roles reach only the classes and subjects their holder teaches.
UPDATE "roles" SET "scope" = 'TEACHING'
WHERE "tenantId" IS NULL AND "key" IN ('TEACHER', 'CLASS_TEACHER', 'HOD');
