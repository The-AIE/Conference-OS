-- #1066: close concurrent one-time karma award races.
--
-- Keep this separate from the earlier activity-fulfillment migration because
-- preview databases may already have recorded that migration before this
-- follow-up invariant was introduced.

ALTER TABLE "KarmaLedgerEntry" ADD COLUMN IF NOT EXISTS "oneTimeKey" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "KarmaLedgerEntry_oneTimeKey_key"
    ON "KarmaLedgerEntry"("oneTimeKey");
