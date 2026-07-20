-- CreateEnum
CREATE TYPE "SlackTrigger" AS ENUM ('ANNOUNCEMENT', 'NEW_REGISTRATION', 'CFP_SUBMISSION', 'TICKET_MILESTONE');

-- CreateEnum
CREATE TYPE "SlackDeliveryStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'SKIPPED');

-- AlterTable
ALTER TABLE "UserProfile" ADD COLUMN "youtubeUrl" TEXT;

-- CreateTable
CREATE TABLE "SlackIntegration" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "webhookUrl" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "triggers" "SlackTrigger"[] DEFAULT ARRAY[]::"SlackTrigger"[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SlackIntegration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SlackDelivery" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "trigger" "SlackTrigger" NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" "SlackDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SlackDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SlackIntegration_eventId_key" ON "SlackIntegration"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "SlackIntegration_id_eventId_key" ON "SlackIntegration"("id", "eventId");

-- CreateIndex
CREATE INDEX "SlackDelivery_eventId_status_createdAt_idx" ON "SlackDelivery"("eventId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SlackDelivery_eventId_idempotencyKey_key" ON "SlackDelivery"("eventId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "SlackIntegration" ADD CONSTRAINT "SlackIntegration_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SlackDelivery" ADD CONSTRAINT "SlackDelivery_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SlackDelivery" ADD CONSTRAINT "SlackDelivery_integrationId_eventId_fkey" FOREIGN KEY ("integrationId", "eventId") REFERENCES "SlackIntegration"("id", "eventId") ON DELETE CASCADE ON UPDATE CASCADE;
