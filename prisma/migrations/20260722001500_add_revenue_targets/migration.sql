-- CreateTable
CREATE TABLE "RevenueTarget" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "streamKey" TEXT NOT NULL,
    "targetCents" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,

    CONSTRAINT "RevenueTarget_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RevenueTarget_eventId_idx" ON "RevenueTarget"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "RevenueTarget_eventId_streamKey_key" ON "RevenueTarget"("eventId", "streamKey");

-- AddForeignKey
ALTER TABLE "RevenueTarget" ADD CONSTRAINT "RevenueTarget_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
