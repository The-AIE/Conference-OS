-- CreateTable: SavedSegment (#49)
CREATE TABLE "SavedSegment" (
    "id" TEXT NOT NULL, "eventId" TEXT NOT NULL, "name" TEXT NOT NULL, "definition" JSONB NOT NULL,
    "createdBy" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SavedSegment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SavedSegment_eventId_idx" ON "SavedSegment"("eventId");
ALTER TABLE "SavedSegment" ADD CONSTRAINT "SavedSegment_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable: OffsiteEvent (#72)
CREATE TABLE "OffsiteEvent" (
    "id" TEXT NOT NULL, "eventId" TEXT NOT NULL, "title" TEXT NOT NULL, "description" TEXT,
    "startTime" TIMESTAMP(3), "endTime" TIMESTAMP(3), "locationName" TEXT, "address" TEXT, "mapsUrl" TEXT,
    "sponsorId" TEXT, "capacity" INTEGER, "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OffsiteEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OffsiteEvent_eventId_idx" ON "OffsiteEvent"("eventId");
ALTER TABLE "OffsiteEvent" ADD CONSTRAINT "OffsiteEvent_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OffsiteEvent" ADD CONSTRAINT "OffsiteEvent_sponsorId_fkey" FOREIGN KEY ("sponsorId") REFERENCES "Sponsor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable: CrmSync (#47)
CREATE TABLE "CrmSync" (
    "id" TEXT NOT NULL, "eventId" TEXT NOT NULL, "provider" TEXT NOT NULL, "direction" TEXT NOT NULL,
    "recordType" TEXT NOT NULL, "recordId" TEXT NOT NULL, "crmRecordId" TEXT, "status" TEXT NOT NULL,
    "errorMessage" TEXT, "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CrmSync_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CrmSync_eventId_idx" ON "CrmSync"("eventId");
CREATE INDEX "CrmSync_provider_status_idx" ON "CrmSync"("provider", "status");
ALTER TABLE "CrmSync" ADD CONSTRAINT "CrmSync_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
