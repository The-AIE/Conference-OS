-- #1062: EventJustificationConfig — "Convince Your Boss" letter generator.
--
-- Additive only: one new table, no changes to existing tables, no backfill.
-- Stores the organizer's persuasion copy only; every fact in the rendered
-- letter (dates, venue, price, early-bird deadline) is derived at render time
-- from Event and TicketType so it cannot go stale here.
--
-- "enabled" defaults false so no existing event gains a new public URL
-- without its organizer opting in.
--
-- Guarded and re-runnable per house style: safe to replay against a database
-- that already has the table (e.g. a preview branch created mid-flight).

-- CreateTable
CREATE TABLE IF NOT EXISTS "EventJustificationConfig" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "valueBullets" JSONB,
    "roiHourlyRate" INTEGER,
    "roiHoursSavedPerWeek" INTEGER,
    "showRoiMath" BOOLEAN NOT NULL DEFAULT true,
    "showKnowledgeShare" BOOLEAN NOT NULL DEFAULT true,
    "receiptLine" TEXT,
    "introOverride" TEXT,
    "closingOverride" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventJustificationConfig_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "EventJustificationConfig_eventId_key"
    ON "EventJustificationConfig"("eventId");

-- AddForeignKey
DO $$
BEGIN
    ALTER TABLE "EventJustificationConfig"
        ADD CONSTRAINT "EventJustificationConfig_eventId_fkey"
        FOREIGN KEY ("eventId") REFERENCES "Event"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;
