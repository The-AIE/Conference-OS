-- #869. Run the index preflight in docs/schema-delta.md before deployment.
-- Existing sponsorships keep their original notes and an empty typed link.
ALTER TABLE "EventSponsor" ADD COLUMN "affiliateOrganizationId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "AffiliateOrganization_id_eventId_key"
    ON "AffiliateOrganization" ("id", "eventId");

-- Multiple unlinked sponsorships are allowed in the same event.
CREATE UNIQUE INDEX "EventSponsor_affiliateOrganizationId_eventId_key"
    ON "EventSponsor" ("affiliateOrganizationId", "eventId");

-- PostgreSQL 15+. The required event ID must survive an affiliate deletion.
ALTER TABLE "EventSponsor"
    ADD CONSTRAINT "EventSponsor_affiliateOrganizationId_eventId_fkey"
    FOREIGN KEY ("affiliateOrganizationId", "eventId")
    REFERENCES "AffiliateOrganization" ("id", "eventId")
    ON DELETE SET NULL ("affiliateOrganizationId") ON UPDATE RESTRICT;
