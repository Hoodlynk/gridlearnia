-- AlterEnum
-- Postgres 12+ permits ADD VALUE inside a transaction as long as the new
-- label is not referenced by the same transaction — it is not, here.
ALTER TYPE "ImportEntity" ADD VALUE 'STAFF' AFTER 'GUARDIANS';

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "logoKey" VARCHAR(500);

-- AlterTable
ALTER TABLE "staff" ADD COLUMN     "externalId" VARCHAR(100),
ADD COLUMN     "sourceSystem" VARCHAR(60);

-- CreateIndex
CREATE UNIQUE INDEX "staff_tenantId_externalId_key" ON "staff"("tenantId", "externalId");
