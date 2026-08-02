-- #322: Per-event attendee/participating organizations for the public hero
-- logo marquee. Purely additive — one new table + one new FK index. No
-- existing table or column is touched.
--
-- Guarded (CREATE ... IF NOT EXISTS) to match house style for partially
-- reconciled migration histories.

CREATE TABLE IF NOT EXISTS "EventAttendeeOrganization" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "logoUrl" TEXT,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventAttendeeOrganization_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "EventAttendeeOrganization_eventId_displayOrder_idx"
  ON "EventAttendeeOrganization"("eventId", "displayOrder");

DO $$ BEGIN
  ALTER TABLE "EventAttendeeOrganization"
    ADD CONSTRAINT "EventAttendeeOrganization_eventId_fkey"
    FOREIGN KEY ("eventId") REFERENCES "Event"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
