-- #889 amendment delta (kind enum, template model, benefit linkage).
-- Required because the parent migration (20260728180000_support_crm_collab_889)
-- was edited AFTER environments had already recorded it as applied —
-- migrate deploy skips applied migrations by name, so its late additions
-- never ran. This migration re-states exactly that delta, fully guarded so
-- it no-ops on databases that did receive the edited parent (fresh DBs) and
-- applies cleanly on databases that recorded the pre-amendment version.
-- Never edit an applied migration; always add a new one.

DO $$ BEGIN
  CREATE TYPE "CrmDeliverableKind" AS ENUM ('ASSET', 'DECISION');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

ALTER TABLE "CrmDeliverable"
  ADD COLUMN IF NOT EXISTS "kind" "CrmDeliverableKind" NOT NULL DEFAULT 'ASSET',
  ADD COLUMN IF NOT EXISTS "eventSponsorId" TEXT,
  ADD COLUMN IF NOT EXISTS "sponsorBenefitId" TEXT,
  ADD COLUMN IF NOT EXISTS "templateId" TEXT;

CREATE TABLE IF NOT EXISTS "CrmDeliverableTemplate" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "appliesToRole" "CrmSubjectKind",
    "sponsorBenefitId" TEXT,
    "itemsJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CrmDeliverableTemplate_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CrmDeliverableTemplate_eventId_idx"
  ON "CrmDeliverableTemplate"("eventId");
CREATE INDEX IF NOT EXISTS "CrmDeliverable_eventSponsorId_idx"
  ON "CrmDeliverable"("eventSponsorId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CrmDeliverableTemplate_eventId_fkey') THEN
    ALTER TABLE "CrmDeliverableTemplate"
      ADD CONSTRAINT "CrmDeliverableTemplate_eventId_fkey"
      FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CrmDeliverableTemplate_sponsorBenefitId_fkey') THEN
    ALTER TABLE "CrmDeliverableTemplate"
      ADD CONSTRAINT "CrmDeliverableTemplate_sponsorBenefitId_fkey"
      FOREIGN KEY ("sponsorBenefitId") REFERENCES "SponsorBenefit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CrmDeliverable_eventSponsorId_fkey') THEN
    ALTER TABLE "CrmDeliverable"
      ADD CONSTRAINT "CrmDeliverable_eventSponsorId_fkey"
      FOREIGN KEY ("eventSponsorId") REFERENCES "EventSponsor"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CrmDeliverable_sponsorBenefitId_fkey') THEN
    ALTER TABLE "CrmDeliverable"
      ADD CONSTRAINT "CrmDeliverable_sponsorBenefitId_fkey"
      FOREIGN KEY ("sponsorBenefitId") REFERENCES "SponsorBenefit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CrmDeliverable_templateId_fkey') THEN
    ALTER TABLE "CrmDeliverable"
      ADD CONSTRAINT "CrmDeliverable_templateId_fkey"
      FOREIGN KEY ("templateId") REFERENCES "CrmDeliverableTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
