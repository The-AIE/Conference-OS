-- #876 CRM contact spine: org-scoped CrmContact + links, PARTNER subject kind,
-- generalized pipeline stages, deal amount + expected close.
-- Additive only. No renames/drops. IF NOT EXISTS / ADD VALUE IF NOT EXISTS for
-- re-run safety against unreconciled production migration history.

-- Pipeline stages (board columns beyond PROSPECT/COMMITTED/PAID)
ALTER TYPE "CrmPipelineStage" ADD VALUE IF NOT EXISTS 'LEAD';
ALTER TYPE "CrmPipelineStage" ADD VALUE IF NOT EXISTS 'QUALIFIED';
ALTER TYPE "CrmPipelineStage" ADD VALUE IF NOT EXISTS 'PROPOSAL';
ALTER TYPE "CrmPipelineStage" ADD VALUE IF NOT EXISTS 'LOST';

-- Partner subject kind for pure prospects / partner outreach
ALTER TYPE "CrmSubjectKind" ADD VALUE IF NOT EXISTS 'PARTNER';

-- EventSponsor forecast fields
ALTER TABLE "EventSponsor" ADD COLUMN IF NOT EXISTS "pipelineAmountCents" INTEGER;
ALTER TABLE "EventSponsor" ADD COLUMN IF NOT EXISTS "expectedCloseAt" TIMESTAMP(3);

-- Org-scoped contact identity
CREATE TABLE IF NOT EXISTS "CrmContact" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "firstName" TEXT,
    "lastName" TEXT,
    "phone" TEXT,
    "companyName" TEXT,
    "jobTitle" TEXT,
    "source" TEXT,
    "isProspect" BOOLEAN NOT NULL DEFAULT false,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "roleHints" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CrmContact_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CrmContact_organizationId_email_key"
  ON "CrmContact"("organizationId", "email");
CREATE INDEX IF NOT EXISTS "CrmContact_organizationId_lastName_firstName_idx"
  ON "CrmContact"("organizationId", "lastName", "firstName");
CREATE INDEX IF NOT EXISTS "CrmContact_organizationId_isProspect_idx"
  ON "CrmContact"("organizationId", "isProspect");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'CrmContact_organizationId_fkey'
  ) THEN
    ALTER TABLE "CrmContact"
      ADD CONSTRAINT "CrmContact_organizationId_fkey"
      FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Contact → subject join
CREATE TABLE IF NOT EXISTS "CrmContactLink" (
    "id" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "eventId" TEXT,
    "subjectKind" "CrmSubjectKind" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CrmContactLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CrmContactLink_contactId_subjectKind_subjectId_key"
  ON "CrmContactLink"("contactId", "subjectKind", "subjectId");
CREATE INDEX IF NOT EXISTS "CrmContactLink_subjectKind_subjectId_idx"
  ON "CrmContactLink"("subjectKind", "subjectId");
CREATE INDEX IF NOT EXISTS "CrmContactLink_eventId_subjectKind_idx"
  ON "CrmContactLink"("eventId", "subjectKind");
CREATE INDEX IF NOT EXISTS "CrmContactLink_contactId_idx"
  ON "CrmContactLink"("contactId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'CrmContactLink_contactId_fkey'
  ) THEN
    ALTER TABLE "CrmContactLink"
      ADD CONSTRAINT "CrmContactLink_contactId_fkey"
      FOREIGN KEY ("contactId") REFERENCES "CrmContact"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'CrmContactLink_eventId_fkey'
  ) THEN
    ALTER TABLE "CrmContactLink"
      ADD CONSTRAINT "CrmContactLink_eventId_fkey"
      FOREIGN KEY ("eventId") REFERENCES "Event"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
