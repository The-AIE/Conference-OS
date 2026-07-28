-- #877 Support desk inbound: SupportQueue / SupportCase / SupportCaseMessage /
-- QueueRoutingRule. Additive only. Naming: SupportCase never "ticket".
-- IF NOT EXISTS / DO blocks for re-run safety against unreconciled history.

-- Enums
DO $$ BEGIN
  CREATE TYPE "SupportCaseStatus" AS ENUM ('OPEN', 'PENDING', 'RESOLVED', 'CLOSED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "SupportCasePriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "SupportCaseMessageDirection" AS ENUM ('INBOUND', 'OUTBOUND');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "QueueRoutingMatchKind" AS ENUM (
    'TO_ADDRESS',
    'FROM_DOMAIN',
    'FROM_EMAIL',
    'SUBJECT_KEYWORD'
  );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- SupportQueue
CREATE TABLE IF NOT EXISTS "SupportQueue" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "inboundAddress" TEXT,
    "slaMinutes" INTEGER,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SupportQueue_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "SupportQueue_eventId_slug_key"
  ON "SupportQueue"("eventId", "slug");
CREATE INDEX IF NOT EXISTS "SupportQueue_eventId_isDefault_idx"
  ON "SupportQueue"("eventId", "isDefault");
CREATE INDEX IF NOT EXISTS "SupportQueue_inboundAddress_idx"
  ON "SupportQueue"("inboundAddress");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SupportQueue_eventId_fkey'
  ) THEN
    ALTER TABLE "SupportQueue"
      ADD CONSTRAINT "SupportQueue_eventId_fkey"
      FOREIGN KEY ("eventId") REFERENCES "Event"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- SupportCase
CREATE TABLE IF NOT EXISTS "SupportCase" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "queueId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "status" "SupportCaseStatus" NOT NULL DEFAULT 'OPEN',
    "priority" "SupportCasePriority" NOT NULL DEFAULT 'NORMAL',
    "assigneeClerkId" TEXT,
    "subject" TEXT NOT NULL,
    "fromEmail" TEXT NOT NULL,
    "fromName" TEXT,
    "subjectKind" "CrmSubjectKind",
    "subjectId" TEXT,
    "firstResponseAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SupportCase_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "SupportCase_eventId_number_key"
  ON "SupportCase"("eventId", "number");
CREATE INDEX IF NOT EXISTS "SupportCase_eventId_status_updatedAt_idx"
  ON "SupportCase"("eventId", "status", "updatedAt");
CREATE INDEX IF NOT EXISTS "SupportCase_queueId_status_idx"
  ON "SupportCase"("queueId", "status");
CREATE INDEX IF NOT EXISTS "SupportCase_fromEmail_idx"
  ON "SupportCase"("fromEmail");
CREATE INDEX IF NOT EXISTS "SupportCase_eventId_subjectKind_subjectId_idx"
  ON "SupportCase"("eventId", "subjectKind", "subjectId");
CREATE INDEX IF NOT EXISTS "SupportCase_assigneeClerkId_idx"
  ON "SupportCase"("assigneeClerkId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SupportCase_eventId_fkey'
  ) THEN
    ALTER TABLE "SupportCase"
      ADD CONSTRAINT "SupportCase_eventId_fkey"
      FOREIGN KEY ("eventId") REFERENCES "Event"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SupportCase_queueId_fkey'
  ) THEN
    ALTER TABLE "SupportCase"
      ADD CONSTRAINT "SupportCase_queueId_fkey"
      FOREIGN KEY ("queueId") REFERENCES "SupportQueue"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- SupportCaseMessage
CREATE TABLE IF NOT EXISTS "SupportCaseMessage" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "direction" "SupportCaseMessageDirection" NOT NULL,
    "messageId" TEXT NOT NULL,
    "inReplyTo" TEXT,
    "referencesHeader" TEXT,
    "fromEmail" TEXT NOT NULL,
    "toEmails" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "subject" TEXT,
    "bodyText" TEXT,
    "bodyHtmlSanitized" TEXT,
    "attachmentsJson" JSONB,
    "resendEmailId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupportCaseMessage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "SupportCaseMessage_messageId_key"
  ON "SupportCaseMessage"("messageId");
CREATE INDEX IF NOT EXISTS "SupportCaseMessage_caseId_createdAt_idx"
  ON "SupportCaseMessage"("caseId", "createdAt");
CREATE INDEX IF NOT EXISTS "SupportCaseMessage_inReplyTo_idx"
  ON "SupportCaseMessage"("inReplyTo");
CREATE INDEX IF NOT EXISTS "SupportCaseMessage_resendEmailId_idx"
  ON "SupportCaseMessage"("resendEmailId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'SupportCaseMessage_caseId_fkey'
  ) THEN
    ALTER TABLE "SupportCaseMessage"
      ADD CONSTRAINT "SupportCaseMessage_caseId_fkey"
      FOREIGN KEY ("caseId") REFERENCES "SupportCase"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- QueueRoutingRule
CREATE TABLE IF NOT EXISTS "QueueRoutingRule" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "queueId" TEXT NOT NULL,
    "matchKind" "QueueRoutingMatchKind" NOT NULL,
    "matchValue" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "QueueRoutingRule_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "QueueRoutingRule_eventId_enabled_priority_idx"
  ON "QueueRoutingRule"("eventId", "enabled", "priority");
CREATE INDEX IF NOT EXISTS "QueueRoutingRule_queueId_idx"
  ON "QueueRoutingRule"("queueId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'QueueRoutingRule_eventId_fkey'
  ) THEN
    ALTER TABLE "QueueRoutingRule"
      ADD CONSTRAINT "QueueRoutingRule_eventId_fkey"
      FOREIGN KEY ("eventId") REFERENCES "Event"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'QueueRoutingRule_queueId_fkey'
  ) THEN
    ALTER TABLE "QueueRoutingRule"
      ADD CONSTRAINT "QueueRoutingRule_queueId_fkey"
      FOREIGN KEY ("queueId") REFERENCES "SupportQueue"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
