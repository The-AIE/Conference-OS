-- #1213: Per-event public landing page section order + visibility.
-- Purely additive — one new table + FK + unique + index. No existing table
-- or column is touched.
--
-- Guarded (CREATE ... IF NOT EXISTS / duplicate_object) to match house style
-- for partially reconciled migration histories.

CREATE TABLE IF NOT EXISTS "EventPageSection" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "sectionKey" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "isVisible" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventPageSection_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "EventPageSection_eventId_sectionKey_key"
  ON "EventPageSection"("eventId", "sectionKey");

CREATE INDEX IF NOT EXISTS "EventPageSection_eventId_position_idx"
  ON "EventPageSection"("eventId", "position");

DO $$ BEGIN
  ALTER TABLE "EventPageSection"
    ADD CONSTRAINT "EventPageSection_eventId_fkey"
    FOREIGN KEY ("eventId") REFERENCES "Event"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
