-- #292 delta on #291 BugReport: type (BUG|FEEDBACK) + optional severity.
-- Additive only: two new columns. Existing rows get type='BUG' via DEFAULT;
-- severity stays NULL. No renames/drops/backfill scripts.

-- AlterTable
ALTER TABLE "BugReport" ADD COLUMN "type" TEXT NOT NULL DEFAULT 'BUG';
ALTER TABLE "BugReport" ADD COLUMN "severity" TEXT;
