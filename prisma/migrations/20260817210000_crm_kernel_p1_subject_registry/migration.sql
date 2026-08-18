-- CRM kernel P1: subject-kind string companions + pipelines-as-data.
-- Additive only. Frozen CrmSubjectKind / CrmPipelineStage enums are untouched.
-- Companion columns stay nullable (null = not yet backfilled; fall back to enum).
-- Data UPDATEs/INSERTs are idempotent (WHERE IS NULL / ON CONFLICT DO NOTHING).

-- CreateTable
CREATE TABLE "CrmPipeline" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "subjectKindKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmPipeline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmPipelineStageDef" (
    "id" TEXT NOT NULL,
    "pipelineId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "legacyStage" "CrmPipelineStage",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmPipelineStageDef_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "CrmContactLink" ADD COLUMN "subjectKindKey" TEXT;

-- AlterTable
ALTER TABLE "CrmContactCollision" ADD COLUMN "incomingSubjectKindKey" TEXT;

-- AlterTable
ALTER TABLE "CrmNote" ADD COLUMN "subjectKindKey" TEXT;

-- AlterTable
ALTER TABLE "CrmTask" ADD COLUMN "subjectKindKey" TEXT;

-- AlterTable
ALTER TABLE "CrmTagAssignment" ADD COLUMN "subjectKindKey" TEXT;

-- AlterTable
ALTER TABLE "CrmActivity" ADD COLUMN "subjectKindKey" TEXT;

-- AlterTable
ALTER TABLE "SupportCase" ADD COLUMN "subjectKindKey" TEXT;

-- AlterTable
ALTER TABLE "CrmDeliverableTemplate" ADD COLUMN "appliesToRoleKey" TEXT;

-- AlterTable
ALTER TABLE "CrmDeliverable" ADD COLUMN "subjectKindKey" TEXT;

-- AlterTable
ALTER TABLE "EventSponsor" ADD COLUMN "pipelineStageId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "CrmPipeline_organizationId_key_key" ON "CrmPipeline"("organizationId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "CrmPipelineStageDef_pipelineId_key_key" ON "CrmPipelineStageDef"("pipelineId", "key");

-- CreateIndex
CREATE INDEX "CrmPipelineStageDef_pipelineId_position_idx" ON "CrmPipelineStageDef"("pipelineId", "position");

-- CreateIndex
CREATE INDEX "CrmContactLink_contactId_subjectKindKey_subjectId_idx" ON "CrmContactLink"("contactId", "subjectKindKey", "subjectId");

-- CreateIndex
CREATE INDEX "CrmContactLink_subjectKindKey_subjectId_idx" ON "CrmContactLink"("subjectKindKey", "subjectId");

-- CreateIndex
CREATE INDEX "CrmContactLink_eventId_subjectKindKey_idx" ON "CrmContactLink"("eventId", "subjectKindKey");

-- CreateIndex
CREATE INDEX "CrmNote_eventId_subjectKindKey_subjectId_idx" ON "CrmNote"("eventId", "subjectKindKey", "subjectId");

-- CreateIndex
CREATE INDEX "CrmTask_eventId_subjectKindKey_subjectId_idx" ON "CrmTask"("eventId", "subjectKindKey", "subjectId");

-- CreateIndex
CREATE INDEX "CrmTagAssignment_tagId_subjectKindKey_subjectId_idx" ON "CrmTagAssignment"("tagId", "subjectKindKey", "subjectId");

-- CreateIndex
CREATE INDEX "CrmTagAssignment_eventId_subjectKindKey_subjectId_idx" ON "CrmTagAssignment"("eventId", "subjectKindKey", "subjectId");

-- CreateIndex
CREATE INDEX "CrmActivity_eventId_subjectKindKey_subjectId_createdAt_idx" ON "CrmActivity"("eventId", "subjectKindKey", "subjectId", "createdAt");

-- CreateIndex
CREATE INDEX "SupportCase_eventId_subjectKindKey_subjectId_idx" ON "SupportCase"("eventId", "subjectKindKey", "subjectId");

-- CreateIndex
CREATE INDEX "CrmDeliverable_eventId_subjectKindKey_subjectId_idx" ON "CrmDeliverable"("eventId", "subjectKindKey", "subjectId");

-- CreateIndex
CREATE INDEX "EventSponsor_pipelineStageId_idx" ON "EventSponsor"("pipelineStageId");

-- AddForeignKey
ALTER TABLE "CrmPipeline" ADD CONSTRAINT "CrmPipeline_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmPipelineStageDef" ADD CONSTRAINT "CrmPipelineStageDef_pipelineId_fkey" FOREIGN KEY ("pipelineId") REFERENCES "CrmPipeline"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventSponsor" ADD CONSTRAINT "EventSponsor_pipelineStageId_fkey" FOREIGN KEY ("pipelineStageId") REFERENCES "CrmPipelineStageDef"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill string companions from the frozen enum (lowercase). Idempotent.
UPDATE "CrmContactLink" SET "subjectKindKey" = lower("subjectKind"::text) WHERE "subjectKindKey" IS NULL;
UPDATE "CrmContactCollision" SET "incomingSubjectKindKey" = lower("incomingSubjectKind"::text) WHERE "incomingSubjectKindKey" IS NULL;
UPDATE "CrmNote" SET "subjectKindKey" = lower("subjectKind"::text) WHERE "subjectKindKey" IS NULL;
UPDATE "CrmTask" SET "subjectKindKey" = lower("subjectKind"::text) WHERE "subjectKindKey" IS NULL;
UPDATE "CrmTagAssignment" SET "subjectKindKey" = lower("subjectKind"::text) WHERE "subjectKindKey" IS NULL;
UPDATE "CrmActivity" SET "subjectKindKey" = lower("subjectKind"::text) WHERE "subjectKindKey" IS NULL;
UPDATE "SupportCase" SET "subjectKindKey" = lower("subjectKind"::text) WHERE "subjectKindKey" IS NULL AND "subjectKind" IS NOT NULL;
UPDATE "CrmDeliverableTemplate" SET "appliesToRoleKey" = lower("appliesToRole"::text) WHERE "appliesToRoleKey" IS NULL AND "appliesToRole" IS NOT NULL;
UPDATE "CrmDeliverable" SET "subjectKindKey" = lower("subjectKind"::text) WHERE "subjectKindKey" IS NULL;

-- Seed default sponsor_deal pipeline + seven enum stages for every Organization.
-- Deterministic ids so the migration is idempotent and re-runnable.
INSERT INTO "CrmPipeline" ("id", "organizationId", "key", "name", "subjectKindKey", "createdAt", "updatedAt")
SELECT
    'crmpl_' || "id",
    "id",
    'sponsor_deal',
    'Sponsor deal',
    'event_sponsor',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "Organization"
ON CONFLICT ("organizationId", "key") DO NOTHING;

INSERT INTO "CrmPipelineStageDef" ("id", "pipelineId", "key", "name", "position", "legacyStage", "createdAt", "updatedAt")
SELECT
    'crmps_' || o."id" || '_lead',
    'crmpl_' || o."id",
    'lead',
    'Lead',
    0,
    'LEAD'::"CrmPipelineStage",
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "Organization" o
ON CONFLICT ("pipelineId", "key") DO NOTHING;

INSERT INTO "CrmPipelineStageDef" ("id", "pipelineId", "key", "name", "position", "legacyStage", "createdAt", "updatedAt")
SELECT
    'crmps_' || o."id" || '_prospect',
    'crmpl_' || o."id",
    'prospect',
    'Prospect',
    1,
    'PROSPECT'::"CrmPipelineStage",
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "Organization" o
ON CONFLICT ("pipelineId", "key") DO NOTHING;

INSERT INTO "CrmPipelineStageDef" ("id", "pipelineId", "key", "name", "position", "legacyStage", "createdAt", "updatedAt")
SELECT
    'crmps_' || o."id" || '_qualified',
    'crmpl_' || o."id",
    'qualified',
    'Qualified',
    2,
    'QUALIFIED'::"CrmPipelineStage",
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "Organization" o
ON CONFLICT ("pipelineId", "key") DO NOTHING;

INSERT INTO "CrmPipelineStageDef" ("id", "pipelineId", "key", "name", "position", "legacyStage", "createdAt", "updatedAt")
SELECT
    'crmps_' || o."id" || '_proposal',
    'crmpl_' || o."id",
    'proposal',
    'Proposal',
    3,
    'PROPOSAL'::"CrmPipelineStage",
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "Organization" o
ON CONFLICT ("pipelineId", "key") DO NOTHING;

INSERT INTO "CrmPipelineStageDef" ("id", "pipelineId", "key", "name", "position", "legacyStage", "createdAt", "updatedAt")
SELECT
    'crmps_' || o."id" || '_committed',
    'crmpl_' || o."id",
    'committed',
    'Committed',
    4,
    'COMMITTED'::"CrmPipelineStage",
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "Organization" o
ON CONFLICT ("pipelineId", "key") DO NOTHING;

INSERT INTO "CrmPipelineStageDef" ("id", "pipelineId", "key", "name", "position", "legacyStage", "createdAt", "updatedAt")
SELECT
    'crmps_' || o."id" || '_paid',
    'crmpl_' || o."id",
    'paid',
    'Paid',
    5,
    'PAID'::"CrmPipelineStage",
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "Organization" o
ON CONFLICT ("pipelineId", "key") DO NOTHING;

INSERT INTO "CrmPipelineStageDef" ("id", "pipelineId", "key", "name", "position", "legacyStage", "createdAt", "updatedAt")
SELECT
    'crmps_' || o."id" || '_lost',
    'crmpl_' || o."id",
    'lost',
    'Lost',
    6,
    'LOST'::"CrmPipelineStage",
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "Organization" o
ON CONFLICT ("pipelineId", "key") DO NOTHING;
