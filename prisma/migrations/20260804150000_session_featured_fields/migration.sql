-- AlterTable
ALTER TABLE "Session" ADD COLUMN "isFeatured" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Session" ADD COLUMN "featuredOrder" INTEGER;

-- CreateIndex
CREATE INDEX "Session_eventId_trackId_isFeatured_featuredOrder_idx"
ON "Session"("eventId", "trackId", "isFeatured", "featuredOrder");
