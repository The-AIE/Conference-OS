-- #1363: Event plan of record (sections, live-data figure bindings,
-- task supersession, outbound document provenance). Additive only:
-- new tables, nullable columns on ProjectTask / ProjectTemplate, and a
-- partial unique index so at most one isOfRecord plan exists per event.
-- Existing Production Hub rows are unchanged.

-- CreateTable
CREATE TABLE "EventPlan" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "projectId" TEXT,
    "name" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "isOfRecord" BOOLEAN NOT NULL DEFAULT false,
    "ofRecordAt" TIMESTAMP(3),
    "ofRecordByClerkId" TEXT,
    "anchorAt" TIMESTAMP(3),
    "sourceKey" TEXT,
    "createdByClerkId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventPlanSection" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "sectionNumber" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "prose" TEXT NOT NULL DEFAULT '',
    "tablesJson" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventPlanSection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventPlanFigure" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "bindingJson" JSONB NOT NULL,
    "acknowledgedValue" INTEGER,
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedByClerkId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventPlanFigure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventPlanFigureRef" (
    "id" TEXT NOT NULL,
    "figureId" TEXT NOT NULL,
    "sectionId" TEXT,
    "taskId" TEXT,

    CONSTRAINT "EventPlanFigureRef_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventPlanDocument" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "url" TEXT,
    "notes" TEXT,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "generatedByClerkId" TEXT,

    CONSTRAINT "EventPlanDocument_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "ProjectTask" ADD COLUMN IF NOT EXISTS "sectionId" TEXT;
ALTER TABLE "ProjectTask" ADD COLUMN IF NOT EXISTS "supersededById" TEXT;
ALTER TABLE "ProjectTask" ADD COLUMN IF NOT EXISTS "sourceNumber" INTEGER;

ALTER TABLE "ProjectTemplate" ADD COLUMN IF NOT EXISTS "sectionsJson" JSONB;
ALTER TABLE "ProjectTemplate" ADD COLUMN IF NOT EXISTS "figuresJson" JSONB;

CREATE UNIQUE INDEX "EventPlan_projectId_key" ON "EventPlan"("projectId");
CREATE INDEX "EventPlan_eventId_isOfRecord_idx" ON "EventPlan"("eventId", "isOfRecord");
CREATE UNIQUE INDEX "EventPlan_eventId_sourceKey_key" ON "EventPlan"("eventId", "sourceKey");
CREATE UNIQUE INDEX "EventPlan_one_of_record_per_event" ON "EventPlan"("eventId") WHERE "isOfRecord" = true;

CREATE UNIQUE INDEX "EventPlanSection_planId_sectionNumber_key" ON "EventPlanSection"("planId", "sectionNumber");
CREATE INDEX "EventPlanSection_planId_sortOrder_idx" ON "EventPlanSection"("planId", "sortOrder");

CREATE UNIQUE INDEX "EventPlanFigure_planId_key_key" ON "EventPlanFigure"("planId", "key");

CREATE INDEX "EventPlanFigureRef_figureId_idx" ON "EventPlanFigureRef"("figureId");
CREATE INDEX "EventPlanFigureRef_sectionId_idx" ON "EventPlanFigureRef"("sectionId");
CREATE INDEX "EventPlanFigureRef_taskId_idx" ON "EventPlanFigureRef"("taskId");

CREATE INDEX "EventPlanDocument_planId_generatedAt_idx" ON "EventPlanDocument"("planId", "generatedAt");

CREATE INDEX "ProjectTask_sectionId_idx" ON "ProjectTask"("sectionId");
CREATE INDEX "ProjectTask_supersededById_idx" ON "ProjectTask"("supersededById");

ALTER TABLE "EventPlan" ADD CONSTRAINT "EventPlan_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventPlan" ADD CONSTRAINT "EventPlan_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EventPlanSection" ADD CONSTRAINT "EventPlanSection_planId_fkey" FOREIGN KEY ("planId") REFERENCES "EventPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EventPlanFigure" ADD CONSTRAINT "EventPlanFigure_planId_fkey" FOREIGN KEY ("planId") REFERENCES "EventPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EventPlanFigureRef" ADD CONSTRAINT "EventPlanFigureRef_figureId_fkey" FOREIGN KEY ("figureId") REFERENCES "EventPlanFigure"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventPlanFigureRef" ADD CONSTRAINT "EventPlanFigureRef_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "EventPlanSection"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "EventPlanFigureRef" ADD CONSTRAINT "EventPlanFigureRef_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "ProjectTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EventPlanDocument" ADD CONSTRAINT "EventPlanDocument_planId_fkey" FOREIGN KEY ("planId") REFERENCES "EventPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ProjectTask" ADD CONSTRAINT "ProjectTask_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "EventPlanSection"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ProjectTask" ADD CONSTRAINT "ProjectTask_supersededById_fkey" FOREIGN KEY ("supersededById") REFERENCES "ProjectTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;
