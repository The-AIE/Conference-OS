-- #1845: preserve the already-applied enum column while moving application
-- reads and writes to open-ended TEXT storage. This migration is deliberately
-- staged so existing values are copied before the new column becomes required.

-- AddColumn
ALTER TABLE "HomepageSection" ADD COLUMN "typeText" TEXT;

-- Backfill
UPDATE "HomepageSection"
SET "typeText" = "type"::TEXT
WHERE "typeText" IS NULL;

-- RequireBackfilledColumn
ALTER TABLE "HomepageSection" ALTER COLUMN "typeText" SET NOT NULL;

-- DefaultIgnoredLegacyColumn
ALTER TABLE "HomepageSection" ALTER COLUMN "type" SET DEFAULT 'HERO';
