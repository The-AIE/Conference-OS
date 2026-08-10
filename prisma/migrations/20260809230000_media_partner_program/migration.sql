-- #1248: Media partner program — MEDIA tier kind, EventSponsor CTA fields,
-- MediaRegistration → EventSponsor sponsored-slot link, and MediaPartnerApplication.
-- Additive only: new enum value, nullable columns, one new table + indexes/FKs.

-- CreateEnum value (IF NOT EXISTS for re-run safety on preview branches)
ALTER TYPE "SponsorTierKind" ADD VALUE IF NOT EXISTS 'MEDIA';

-- CreateEnum
CREATE TYPE "MediaPartnerApplicationStatus" AS ENUM ('SUBMITTED', 'APPROVED', 'DENIED');

-- AlterTable EventSponsor: VirtualBoothOffer-shaped CTA (#1248)
ALTER TABLE "EventSponsor" ADD COLUMN IF NOT EXISTS "ctaTitle" TEXT;
ALTER TABLE "EventSponsor" ADD COLUMN IF NOT EXISTS "ctaDescription" TEXT;
ALTER TABLE "EventSponsor" ADD COLUMN IF NOT EXISTS "ctaUrl" TEXT;
ALTER TABLE "EventSponsor" ADD COLUMN IF NOT EXISTS "ctaLabel" TEXT;

-- AlterTable MediaRegistration: optional sponsoring media-partner link
ALTER TABLE "MediaRegistration" ADD COLUMN IF NOT EXISTS "sponsoringEventSponsorId" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "MediaRegistration_sponsoringEventSponsorId_idx"
  ON "MediaRegistration"("sponsoringEventSponsorId");

-- #1248 concurrency: one active sponsored slot per partner+email (idempotent retries).
-- Partial unique index is the DB-level guarantee against double-consume of the
-- same logical submission; quota itself is enforced under FOR UPDATE on the
-- EventSponsor row inside an interactive transaction (see media-partner-press-quota).
CREATE UNIQUE INDEX IF NOT EXISTS "MediaRegistration_sponsoringEventSponsorId_email_active_uidx"
  ON "MediaRegistration" ("sponsoringEventSponsorId", (lower("email")))
  WHERE "sponsoringEventSponsorId" IS NOT NULL
    AND status IN ('SUBMITTED', 'APPROVED');

-- AddForeignKey (idempotent guard: only add when missing)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'MediaRegistration_sponsoringEventSponsorId_fkey'
  ) THEN
    ALTER TABLE "MediaRegistration"
      ADD CONSTRAINT "MediaRegistration_sponsoringEventSponsorId_fkey"
      FOREIGN KEY ("sponsoringEventSponsorId") REFERENCES "EventSponsor"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "MediaPartnerApplication" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "tierId" TEXT NOT NULL,
    "orgName" TEXT NOT NULL,
    "website" TEXT,
    "logoUrl" TEXT,
    "description" TEXT,
    "contactName" TEXT NOT NULL,
    "contactEmail" TEXT NOT NULL,
    "ctaTitle" TEXT,
    "ctaDescription" TEXT,
    "ctaUrl" TEXT,
    "ctaLabel" TEXT,
    "status" "MediaPartnerApplicationStatus" NOT NULL DEFAULT 'SUBMITTED',
    "reviewedBy" TEXT,
    "reviewNotes" TEXT,
    "eventSponsorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaPartnerApplication_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "MediaPartnerApplication_eventId_status_idx"
  ON "MediaPartnerApplication"("eventId", "status");

CREATE INDEX IF NOT EXISTS "MediaPartnerApplication_eventId_createdAt_idx"
  ON "MediaPartnerApplication"("eventId", "createdAt");

CREATE INDEX IF NOT EXISTS "MediaPartnerApplication_tierId_idx"
  ON "MediaPartnerApplication"("tierId");

CREATE INDEX IF NOT EXISTS "MediaPartnerApplication_eventSponsorId_idx"
  ON "MediaPartnerApplication"("eventSponsorId");

-- AddForeignKeys
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'MediaPartnerApplication_eventId_fkey'
  ) THEN
    ALTER TABLE "MediaPartnerApplication"
      ADD CONSTRAINT "MediaPartnerApplication_eventId_fkey"
      FOREIGN KEY ("eventId") REFERENCES "Event"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'MediaPartnerApplication_tierId_fkey'
  ) THEN
    ALTER TABLE "MediaPartnerApplication"
      ADD CONSTRAINT "MediaPartnerApplication_tierId_fkey"
      FOREIGN KEY ("tierId") REFERENCES "SponsorTier"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'MediaPartnerApplication_eventSponsorId_fkey'
  ) THEN
    ALTER TABLE "MediaPartnerApplication"
      ADD CONSTRAINT "MediaPartnerApplication_eventSponsorId_fkey"
      FOREIGN KEY ("eventSponsorId") REFERENCES "EventSponsor"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
