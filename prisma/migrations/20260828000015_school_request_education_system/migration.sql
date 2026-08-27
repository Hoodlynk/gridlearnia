-- AlterTable: which education system the applicant picked during onboarding
-- (ISO 3166-1 alpha-2 country code, or an INT-* international curriculum key).
-- Existing requests predate the picker and stay NULL.
ALTER TABLE "school_requests" ADD COLUMN "educationSystem" VARCHAR(20);
