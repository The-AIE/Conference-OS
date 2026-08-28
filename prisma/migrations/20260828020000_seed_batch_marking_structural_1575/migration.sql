-- #1575: row-level seed provenance on the remaining Event-cascade structural
-- models. Null = unmarked (provenance unknown), NOT "real" -- same contract
-- as #1364/#1421 on Event/Session/SessionSpeaker/TicketType/Sponsor/FaqItem.
-- A non-null value names the seed batch that created the row. Only non-null
-- rows are purge-eligible; this lets purge-seeded-events.ts stop treating
-- every Track/SponsorTier/SponsorBenefit/EventSponsor/VolunteerNeed/
-- WorkshopMaterial row as unmarked-by-definition when it was actually
-- created by a seeder run.
--
-- EventPolicy is included for the same additive-safety reason: NULL still
-- always blocks purge, so this weakens nothing for genuinely unmarked rows.
-- No current seeder creates EventPolicy rows -- this column is
-- forward-looking only for that one model.
--
-- Additive only -- nullable TEXT, no default, no NOT NULL, no indexes
-- required for this slice.
--
-- DDL only. No backfill: existing rows stay NULL (unmarked) until a seed
-- script rewrites them.

ALTER TABLE "EventPolicy" ADD COLUMN "seedBatch" TEXT;
ALTER TABLE "Track" ADD COLUMN "seedBatch" TEXT;
ALTER TABLE "SponsorTier" ADD COLUMN "seedBatch" TEXT;
ALTER TABLE "SponsorBenefit" ADD COLUMN "seedBatch" TEXT;
ALTER TABLE "EventSponsor" ADD COLUMN "seedBatch" TEXT;
ALTER TABLE "VolunteerNeed" ADD COLUMN "seedBatch" TEXT;
ALTER TABLE "WorkshopMaterial" ADD COLUMN "seedBatch" TEXT;
