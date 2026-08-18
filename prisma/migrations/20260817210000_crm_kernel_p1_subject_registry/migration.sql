-- CRM kernel P1: subject-kind string companions + pipelines-as-data.
-- Additive DDL only. Frozen CrmSubjectKind / CrmPipelineStage enums are untouched.
-- Companion columns stay nullable (null = not yet backfilled; fall back to enum).
-- Data backfill + sponsor_deal seed live in scripts/backfill-crm-kernel-p1.ts
-- (docs/runbooks/crm-kernel-p1-backfill.md). Expand first; backfill after.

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
