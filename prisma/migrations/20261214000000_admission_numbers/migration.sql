-- Admission numbers assigned by GridLearnia: the letters each school chooses,
-- and a per-school counter for the number that follows them.
ALTER TABLE "tenants" ADD COLUMN "admissionPrefix" VARCHAR(5),
ADD COLUMN "admissionCounter" INTEGER NOT NULL DEFAULT 0;
