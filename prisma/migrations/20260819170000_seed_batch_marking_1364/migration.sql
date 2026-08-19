-- #1364: row-level seed provenance on the entities demo/fixture paths write.
-- Null = real (organizer or imported) content. A non-null value names the
-- seed batch that created the row. Additive only — nullable TEXT, no default,
-- no NOT NULL, no indexes required for this slice.
--
-- DDL only. No backfill: existing rows stay NULL (real) until a seed script
-- rewrites them.

ALTER TABLE "Event" ADD COLUMN "seedBatch" TEXT;
ALTER TABLE "Session" ADD COLUMN "seedBatch" TEXT;
ALTER TABLE "SessionSpeaker" ADD COLUMN "seedBatch" TEXT;
ALTER TABLE "TicketType" ADD COLUMN "seedBatch" TEXT;
ALTER TABLE "Sponsor" ADD COLUMN "seedBatch" TEXT;
ALTER TABLE "FaqItem" ADD COLUMN "seedBatch" TEXT;
