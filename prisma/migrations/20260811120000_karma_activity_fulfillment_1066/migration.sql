-- #1066: agent-fulfillable KarmaActivity columns + isOneTime on the row.
--
-- Additive only: new enum, new nullable/defaulted columns, indexes, FK.
-- Backfills isOneTime for the two keys previously hardcoded in
-- ONE_TIME_ACTIVITY_KEYS (profile_complete, meetup_member).
-- Safe to re-run (IF NOT EXISTS / duplicate_object guards).

-- CreateEnum
DO $$
BEGIN
    CREATE TYPE "KarmaFulfillment" AS ENUM ('CLICK_OUT', 'IN_APP', 'AUTOMATIC');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- AlterTable: additive columns
ALTER TABLE "KarmaActivity" ADD COLUMN IF NOT EXISTS "eventDescription" TEXT;
ALTER TABLE "KarmaActivity" ADD COLUMN IF NOT EXISTS "isOneTime" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "KarmaActivity" ADD COLUMN IF NOT EXISTS "fulfillment" "KarmaFulfillment";
ALTER TABLE "KarmaActivity" ADD COLUMN IF NOT EXISTS "targetUrl" TEXT;
ALTER TABLE "KarmaActivity" ADD COLUMN IF NOT EXISTS "providerKey" TEXT;
ALTER TABLE "KarmaActivity" ADD COLUMN IF NOT EXISTS "providerConfig" JSONB;
ALTER TABLE "KarmaActivity" ADD COLUMN IF NOT EXISTS "incentiveCopy" TEXT;
ALTER TABLE "KarmaActivity" ADD COLUMN IF NOT EXISTS "category" TEXT;
ALTER TABLE "KarmaActivity" ADD COLUMN IF NOT EXISTS "iconUrl" TEXT;
ALTER TABLE "KarmaActivity" ADD COLUMN IF NOT EXISTS "sortOrder" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "KarmaActivity" ADD COLUMN IF NOT EXISTS "organizationId" TEXT;

-- Close concurrent one-time award races without rewriting the append-only
-- legacy ledger. Repeatable and existing rows keep NULL; future one-time
-- awards write a deterministic claim key protected by this unique index.
ALTER TABLE "KarmaLedgerEntry" ADD COLUMN IF NOT EXISTS "oneTimeKey" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "KarmaLedgerEntry_oneTimeKey_key"
    ON "KarmaLedgerEntry"("oneTimeKey");

-- Backfill one-time flags that used to live only in code.
UPDATE "KarmaActivity"
SET "isOneTime" = true
WHERE "key" IN ('profile_complete', 'meetup_member')
  AND "isOneTime" = false;

-- Meetup signup-step metadata (reuse existing key; do not invent a second one).
UPDATE "KarmaActivity"
SET
  "fulfillment" = COALESCE("fulfillment", 'IN_APP'::"KarmaFulfillment"),
  "category" = COALESCE("category", 'community'),
  "sortOrder" = CASE WHEN "sortOrder" = 0 THEN 40 ELSE "sortOrder" END,
  "eventDescription" = COALESCE(
    "eventDescription",
    'Link your Meetup membership to earn karma and stay in the community.'
  )
WHERE "key" = 'meetup_member';

UPDATE "KarmaActivity"
SET
  "fulfillment" = COALESCE("fulfillment", 'AUTOMATIC'::"KarmaFulfillment"),
  "category" = COALESCE("category", 'profile')
WHERE "key" = 'profile_complete';

-- CreateIndex
CREATE INDEX IF NOT EXISTS "KarmaActivity_isActive_sortOrder_idx"
    ON "KarmaActivity"("isActive", "sortOrder");

CREATE INDEX IF NOT EXISTS "KarmaActivity_organizationId_idx"
    ON "KarmaActivity"("organizationId");

CREATE INDEX IF NOT EXISTS "KarmaActivity_category_idx"
    ON "KarmaActivity"("category");

-- AddForeignKey
DO $$
BEGIN
    ALTER TABLE "KarmaActivity"
        ADD CONSTRAINT "KarmaActivity_organizationId_fkey"
        FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;
