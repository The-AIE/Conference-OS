-- CreateEnum
CREATE TYPE "MessageReportStatus" AS ENUM ('OPEN', 'DISMISSED', 'ACTIONED');

-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "peerMessageDailyLimit" INTEGER;

-- AlterTable
ALTER TABLE "Registration" ADD COLUMN     "peerMessagingDisabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "MessageBlock" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "blockerRegistrationId" TEXT NOT NULL,
    "blockedRegistrationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MessageBlock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessageReport" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "reporterRegistrationId" TEXT NOT NULL,
    "reportedRegistrationId" TEXT NOT NULL,
    "reason" TEXT,
    "status" "MessageReportStatus" NOT NULL DEFAULT 'OPEN',
    "actionTaken" TEXT,
    "resolutionNote" TEXT,
    "resolvedByClerkId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MessageReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MessageBlock_eventId_blockedRegistrationId_idx" ON "MessageBlock"("eventId", "blockedRegistrationId");

-- CreateIndex
CREATE INDEX "MessageBlock_blockerRegistrationId_idx" ON "MessageBlock"("blockerRegistrationId");

-- CreateIndex
CREATE UNIQUE INDEX "MessageBlock_eventId_blockerRegistrationId_blockedRegistrat_key" ON "MessageBlock"("eventId", "blockerRegistrationId", "blockedRegistrationId");

-- CreateIndex
CREATE INDEX "MessageReport_eventId_status_createdAt_idx" ON "MessageReport"("eventId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "MessageReport_messageId_idx" ON "MessageReport"("messageId");

-- CreateIndex
CREATE INDEX "MessageReport_reportedRegistrationId_idx" ON "MessageReport"("reportedRegistrationId");

-- CreateIndex
CREATE INDEX "MessageReport_reporterRegistrationId_idx" ON "MessageReport"("reporterRegistrationId");

-- AddForeignKey
ALTER TABLE "MessageBlock" ADD CONSTRAINT "MessageBlock_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageBlock" ADD CONSTRAINT "MessageBlock_blockerRegistrationId_fkey" FOREIGN KEY ("blockerRegistrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageBlock" ADD CONSTRAINT "MessageBlock_blockedRegistrationId_fkey" FOREIGN KEY ("blockedRegistrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageReport" ADD CONSTRAINT "MessageReport_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageReport" ADD CONSTRAINT "MessageReport_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "AttendeeMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageReport" ADD CONSTRAINT "MessageReport_reporterRegistrationId_fkey" FOREIGN KEY ("reporterRegistrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageReport" ADD CONSTRAINT "MessageReport_reportedRegistrationId_fkey" FOREIGN KEY ("reportedRegistrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;
