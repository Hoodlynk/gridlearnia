-- DropIndex
DROP INDEX "classes_classTeacherId_idx";

-- AlterTable
ALTER TABLE "school_requests" ALTER COLUMN "sections" DROP DEFAULT;
