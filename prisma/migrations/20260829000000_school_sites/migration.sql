-- CreateTable
CREATE TABLE "school_sites" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "publishedAt" TIMESTAMP(3),
    "tagline" VARCHAR(160),
    "motto" VARCHAR(160),
    "about" TEXT,
    "foundedYear" INTEGER,
    "brandPrimary" VARCHAR(7),
    "brandSecondary" VARCHAR(7),
    "heroKey" VARCHAR(500),
    "highlights" JSONB NOT NULL DEFAULT '[]',
    "admissionsOpen" BOOLEAN NOT NULL DEFAULT false,
    "admissionsNote" VARCHAR(300),
    "publicEmail" VARCHAR(255),
    "phone" VARCHAR(40),
    "address" VARCHAR(255),
    "website" VARCHAR(255),
    "socials" JSONB NOT NULL DEFAULT '{}',
    "sections" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "school_sites_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "school_sites_tenantId_key" ON "school_sites"("tenantId");

-- CreateIndex
CREATE INDEX "school_sites_published_idx" ON "school_sites"("published");

-- AddForeignKey
ALTER TABLE "school_sites" ADD CONSTRAINT "school_sites_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

