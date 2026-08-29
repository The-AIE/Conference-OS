-- #992: VenueBooth.archived + BoothStatus.RETIRED.
-- Additive only with safe defaults, no backfill. Existing venue-template
-- booths stay unarchived (false); existing BoothSpace rows keep their
-- current status. Postgres 12+ allows ALTER TYPE ... ADD VALUE inside a
-- transaction as long as the new value is not *used* in the same
-- transaction — this migration only declares it (same precedent as
-- 20260726061500_eventtype_meetup_webinar).
--
-- IF NOT EXISTS keeps the migration safe to re-run against a database
-- where the value was already applied out of band (preview branches,
-- partial applies).

ALTER TYPE "BoothStatus" ADD VALUE IF NOT EXISTS 'RETIRED';

ALTER TABLE "VenueBooth" ADD COLUMN "archived" BOOLEAN NOT NULL DEFAULT false;
