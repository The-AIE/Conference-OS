-- CreateTable
CREATE TABLE "EventIntegration" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "config" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventIntegration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EventIntegration_eventId_integrationId_key" ON "EventIntegration"("eventId", "integrationId");

-- CreateIndex
CREATE INDEX "EventIntegration_eventId_idx" ON "EventIntegration"("eventId");

-- AddForeignKey
ALTER TABLE "EventIntegration" ADD CONSTRAINT "EventIntegration_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
