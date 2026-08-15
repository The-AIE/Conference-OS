-- #1221 Multiple contacts for sponsors and community partners.
-- Additive only: new enum + table + indexes + FKs. Existing Sponsor and
-- AffiliateOrganization embedded contact columns are untouched.
-- Data backfill is a separate idempotent script (see
-- scripts/backfill-org-partner-contacts.ts) because INSERT/UPDATE in
-- migration SQL is classified destructive by the migration lint (#1290).

-- CreateEnum
CREATE TYPE "OrgPartnerContactRole" AS ENUM ('BILLING', 'SIGNATORY', 'MARKETING', 'ONSITE', 'OTHER');

-- CreateTable
CREATE TABLE "OrgPartnerContact" (
    "id" TEXT NOT NULL,
    "sponsorId" TEXT,
    "affiliateOrganizationId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" "OrgPartnerContactRole" NOT NULL DEFAULT 'OTHER',
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "sponsorPrimaryFor" TEXT,
    "affiliatePrimaryFor" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrgPartnerContact_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OrgPartnerContact_sponsorPrimaryFor_key" ON "OrgPartnerContact"("sponsorPrimaryFor");

-- CreateIndex
CREATE UNIQUE INDEX "OrgPartnerContact_affiliatePrimaryFor_key" ON "OrgPartnerContact"("affiliatePrimaryFor");

-- CreateIndex
CREATE INDEX "OrgPartnerContact_sponsorId_idx" ON "OrgPartnerContact"("sponsorId");

-- CreateIndex
CREATE INDEX "OrgPartnerContact_affiliateOrganizationId_idx" ON "OrgPartnerContact"("affiliateOrganizationId");

-- CreateIndex
CREATE INDEX "OrgPartnerContact_sponsorId_isPrimary_idx" ON "OrgPartnerContact"("sponsorId", "isPrimary");

-- CreateIndex
CREATE INDEX "OrgPartnerContact_affiliateOrganizationId_isPrimary_idx" ON "OrgPartnerContact"("affiliateOrganizationId", "isPrimary");

-- AddForeignKey
ALTER TABLE "OrgPartnerContact" ADD CONSTRAINT "OrgPartnerContact_sponsorId_fkey" FOREIGN KEY ("sponsorId") REFERENCES "Sponsor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrgPartnerContact" ADD CONSTRAINT "OrgPartnerContact_affiliateOrganizationId_fkey" FOREIGN KEY ("affiliateOrganizationId") REFERENCES "AffiliateOrganization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
