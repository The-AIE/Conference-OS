-- #1141: EventBrite bulk import fields for attendee deduplication + tracking

-- CreateEnum for registration source
DO $$
BEGIN
    CREATE TYPE "RegistrationSource" AS ENUM (
        'NATIVE',
        'EVENTBRITE',
        'CSV'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- AddColumn: eventbriteAttendeeId (unique, for deduplication)
ALTER TABLE "Registration"
ADD COLUMN IF NOT EXISTS "eventbriteAttendeeId" TEXT UNIQUE;

-- AddColumn: eventbriteOrderId (links to payment order)
ALTER TABLE "Registration"
ADD COLUMN IF NOT EXISTS "eventbriteOrderId" TEXT;

-- AddColumn: eventbriteBarcode (preserve original QR code)
ALTER TABLE "Registration"
ADD COLUMN IF NOT EXISTS "eventbriteBarcode" TEXT;

-- AddColumn: registrationSource (track origin)
ALTER TABLE "Registration"
ADD COLUMN IF NOT EXISTS "registrationSource" "RegistrationSource" NOT NULL DEFAULT 'NATIVE';

-- AddColumn: eventbriteTicketClassId to TicketType
ALTER TABLE "TicketType"
ADD COLUMN IF NOT EXISTS "eventbriteTicketClassId" TEXT UNIQUE;

-- CreateIndex for EventBrite deduplication
CREATE INDEX IF NOT EXISTS "Registration_eventbriteAttendeeId_idx" ON "Registration"("eventbriteAttendeeId");
CREATE INDEX IF NOT EXISTS "Registration_eventbriteOrderId_idx" ON "Registration"("eventbriteOrderId");
CREATE INDEX IF NOT EXISTS "Registration_registrationSource_idx" ON "Registration"("registrationSource");

-- `clerkUserId` nullability is deliberately NOT relaxed here. That's a real
-- constraint change (not additive), which the guarded build path
-- (scripts/build.mjs) correctly refuses to apply as drift. Deferred to
-- #1142 (the EventBrite loader, the only consumer that actually needs
-- imported attendees without a Clerk account) — ship it bundled with that
-- feature's own reviewed PR, not ahead of any code that uses it.
