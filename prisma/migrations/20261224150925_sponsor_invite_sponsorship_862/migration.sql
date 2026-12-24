-- #862. Check for mismatched invites and verify any existing index before
-- deployment (see docs/schema-delta.md). The primary key already makes id unique.
CREATE UNIQUE INDEX IF NOT EXISTS "EventSponsor_id_sponsorId_key"
    ON "EventSponsor"("id", "sponsorId");

-- Keep the existing single-column FK. Both delete actions must clear only
-- the optional link, whichever trigger runs first. Requires PostgreSQL 15+.
ALTER TABLE "PartnerOnboardingInvite"
    ADD CONSTRAINT "PartnerOnboardingInvite_eventSponsorId_sponsorId_fkey"
    FOREIGN KEY ("eventSponsorId", "sponsorId")
    REFERENCES "EventSponsor"("id", "sponsorId")
    ON DELETE SET NULL ("eventSponsorId") ON UPDATE NO ACTION;
