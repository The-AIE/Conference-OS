-- #1608: BroadcastRecipient.claimedByStepId records which Inngest claim
-- step owns an in-flight (SCHEDULED) row. A retry of that same step can
-- then self-recognize an uncheckpointed prior success instead of treating
-- updateMany count=0 as a lost claim (which would skip send and strand
-- the row as SCHEDULED, invisible to later PENDING orchestration).
-- Additive only: nullable, no default, no backfill, no index. Existing
-- rows stay NULL and behave as unowned.

ALTER TABLE "BroadcastRecipient" ADD COLUMN IF NOT EXISTS "claimedByStepId" TEXT;
