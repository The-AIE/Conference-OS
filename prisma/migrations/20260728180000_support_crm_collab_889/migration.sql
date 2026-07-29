-- #889 Support/CRM collaboration foundation (additive only).
-- Models/fields for notes, tags, snooze, participants, saved views, CSAT,
-- presence, deliverables, and queue email-updates flag.
-- IF NOT EXISTS / DO blocks for re-run safety against unreconciled history.
-- Naming: SupportCase never "ticket".

-- Enums
DO $$ BEGIN
  CREATE TYPE "SupportParticipantSource" AS ENUM ('TO', 'CC', 'MANUAL');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "CrmDeliverableStatus" AS ENUM (
    'PENDING',
    'RECEIVED',
    'WAIVED',
    'OVERDUE'
  );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- ASSET = contact sends a file/text; DECISION = contact chooses/confirms a benefit option.
DO $$ BEGIN
  CREATE TYPE "CrmDeliverableKind" AS ENUM (
    'ASSET',
    'DECISION'
  );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- SupportQueue.emailUpdatesEnabled (default true for existing queues)
ALTER TABLE "SupportQueue"
  ADD COLUMN IF NOT EXISTS "emailUpdatesEnabled" BOOLEAN NOT NULL DEFAULT true;

-- SupportCase tags / snooze / CSAT (all nullable or defaulted)
ALTER TABLE "SupportCase"
  ADD COLUMN IF NOT EXISTS "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "snoozedUntil" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "csatToken" TEXT,
  ADD COLUMN IF NOT EXISTS "csatSentAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "csatScore" INTEGER,
  ADD COLUMN IF NOT EXISTS "csatComment" TEXT,
  ADD COLUMN IF NOT EXISTS "csatRespondedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "SupportCase_csatToken_key"
  ON "SupportCase"("csatToken");
CREATE INDEX IF NOT EXISTS "SupportCase_eventId_snoozedUntil_idx"
  ON "SupportCase"("eventId", "snoozedUntil");

-- SupportCaseNote
CREATE TABLE IF NOT EXISTS "SupportCaseNote" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "authorClerkId" TEXT NOT NULL,
    "bodyMarkdown" TEXT NOT NULL,
    "mentionedClerkIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupportCaseNote_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "SupportCaseNote_caseId_createdAt_idx"
  ON "SupportCaseNote"("caseId", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SupportCaseNote_caseId_fkey'
  ) THEN
    ALTER TABLE "SupportCaseNote"
      ADD CONSTRAINT "SupportCaseNote_caseId_fkey"
      FOREIGN KEY ("caseId") REFERENCES "SupportCase"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- SupportCaseParticipant
CREATE TABLE IF NOT EXISTS "SupportCaseParticipant" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "source" "SupportParticipantSource" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupportCaseParticipant_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "SupportCaseParticipant_caseId_email_key"
  ON "SupportCaseParticipant"("caseId", "email");
CREATE INDEX IF NOT EXISTS "SupportCaseParticipant_email_idx"
  ON "SupportCaseParticipant"("email");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SupportCaseParticipant_caseId_fkey'
  ) THEN
    ALTER TABLE "SupportCaseParticipant"
      ADD CONSTRAINT "SupportCaseParticipant_caseId_fkey"
      FOREIGN KEY ("caseId") REFERENCES "SupportCase"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- SupportSavedView
CREATE TABLE IF NOT EXISTS "SupportSavedView" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "ownerClerkId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "filtersJson" JSONB NOT NULL,
    "sortJson" JSONB NOT NULL,
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SupportSavedView_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "SupportSavedView_eventId_ownerClerkId_idx"
  ON "SupportSavedView"("eventId", "ownerClerkId");
CREATE INDEX IF NOT EXISTS "SupportSavedView_eventId_shared_idx"
  ON "SupportSavedView"("eventId", "shared");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SupportSavedView_eventId_fkey'
  ) THEN
    ALTER TABLE "SupportSavedView"
      ADD CONSTRAINT "SupportSavedView_eventId_fkey"
      FOREIGN KEY ("eventId") REFERENCES "Event"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- SupportCaseViewer (presence heartbeat)
CREATE TABLE IF NOT EXISTS "SupportCaseViewer" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "clerkId" TEXT NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isReplying" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "SupportCaseViewer_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "SupportCaseViewer_caseId_clerkId_key"
  ON "SupportCaseViewer"("caseId", "clerkId");
CREATE INDEX IF NOT EXISTS "SupportCaseViewer_caseId_lastSeenAt_idx"
  ON "SupportCaseViewer"("caseId", "lastSeenAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SupportCaseViewer_caseId_fkey'
  ) THEN
    ALTER TABLE "SupportCaseViewer"
      ADD CONSTRAINT "SupportCaseViewer_caseId_fkey"
      FOREIGN KEY ("caseId") REFERENCES "SupportCase"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- CrmDeliverableTemplate (role- or benefit-keyed checklist templates)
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

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'CrmDeliverableTemplate_eventId_fkey'
  ) THEN
    ALTER TABLE "CrmDeliverableTemplate"
      ADD CONSTRAINT "CrmDeliverableTemplate_eventId_fkey"
      FOREIGN KEY ("eventId") REFERENCES "Event"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'CrmDeliverableTemplate_sponsorBenefitId_fkey'
  ) THEN
    ALTER TABLE "CrmDeliverableTemplate"
      ADD CONSTRAINT "CrmDeliverableTemplate_sponsorBenefitId_fkey"
      FOREIGN KEY ("sponsorBenefitId") REFERENCES "SponsorBenefit"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- CrmDeliverable
CREATE TABLE IF NOT EXISTS "CrmDeliverable" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "subjectKind" "CrmSubjectKind" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "dueAt" TIMESTAMP(3),
    "status" "CrmDeliverableStatus" NOT NULL DEFAULT 'PENDING',
    "kind" "CrmDeliverableKind" NOT NULL DEFAULT 'ASSET',
    "lastRemindedAt" TIMESTAMP(3),
    "reminderCadenceDays" INTEGER,
    "caseId" TEXT,
    "eventSponsorId" TEXT,
    "sponsorBenefitId" TEXT,
    "templateId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CrmDeliverable_pkey" PRIMARY KEY ("id")
);

-- Amendment columns for tables that already exist from earlier migration apply
ALTER TABLE "CrmDeliverable"
  ADD COLUMN IF NOT EXISTS "kind" "CrmDeliverableKind" NOT NULL DEFAULT 'ASSET',
  ADD COLUMN IF NOT EXISTS "eventSponsorId" TEXT,
  ADD COLUMN IF NOT EXISTS "sponsorBenefitId" TEXT,
  ADD COLUMN IF NOT EXISTS "templateId" TEXT;

CREATE INDEX IF NOT EXISTS "CrmDeliverable_eventId_status_dueAt_idx"
  ON "CrmDeliverable"("eventId", "status", "dueAt");
CREATE INDEX IF NOT EXISTS "CrmDeliverable_eventId_subjectKind_subjectId_idx"
  ON "CrmDeliverable"("eventId", "subjectKind", "subjectId");
CREATE INDEX IF NOT EXISTS "CrmDeliverable_caseId_idx"
  ON "CrmDeliverable"("caseId");
CREATE INDEX IF NOT EXISTS "CrmDeliverable_eventSponsorId_idx"
  ON "CrmDeliverable"("eventSponsorId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'CrmDeliverable_eventId_fkey'
  ) THEN
    ALTER TABLE "CrmDeliverable"
      ADD CONSTRAINT "CrmDeliverable_eventId_fkey"
      FOREIGN KEY ("eventId") REFERENCES "Event"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'CrmDeliverable_caseId_fkey'
  ) THEN
    ALTER TABLE "CrmDeliverable"
      ADD CONSTRAINT "CrmDeliverable_caseId_fkey"
      FOREIGN KEY ("caseId") REFERENCES "SupportCase"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'CrmDeliverable_eventSponsorId_fkey'
  ) THEN
    ALTER TABLE "CrmDeliverable"
      ADD CONSTRAINT "CrmDeliverable_eventSponsorId_fkey"
      FOREIGN KEY ("eventSponsorId") REFERENCES "EventSponsor"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'CrmDeliverable_sponsorBenefitId_fkey'
  ) THEN
    ALTER TABLE "CrmDeliverable"
      ADD CONSTRAINT "CrmDeliverable_sponsorBenefitId_fkey"
      FOREIGN KEY ("sponsorBenefitId") REFERENCES "SponsorBenefit"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'CrmDeliverable_templateId_fkey'
  ) THEN
    ALTER TABLE "CrmDeliverable"
      ADD CONSTRAINT "CrmDeliverable_templateId_fkey"
      FOREIGN KEY ("templateId") REFERENCES "CrmDeliverableTemplate"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
