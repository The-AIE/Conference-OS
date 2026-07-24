-- CreateEnum
CREATE TYPE "DiscordTrigger" AS ENUM ('ANNOUNCEMENT', 'NEW_REGISTRATION', 'CFP_SUBMISSION', 'TICKET_MILESTONE');

-- CreateEnum
CREATE TYPE "DiscordDeliveryStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "DiscordIntegration" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "webhookUrl" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "triggers" "DiscordTrigger"[] DEFAULT ARRAY[]::"DiscordTrigger"[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DiscordIntegration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiscordDelivery" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "trigger" "DiscordTrigger" NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" "DiscordDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DiscordDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DiscordIntegration_eventId_key" ON "DiscordIntegration"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "DiscordIntegration_id_eventId_key" ON "DiscordIntegration"("id", "eventId");

-- CreateIndex
CREATE INDEX "DiscordDelivery_eventId_status_createdAt_idx" ON "DiscordDelivery"("eventId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DiscordDelivery_eventId_idempotencyKey_key" ON "DiscordDelivery"("eventId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "DiscordIntegration" ADD CONSTRAINT "DiscordIntegration_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscordDelivery" ADD CONSTRAINT "DiscordDelivery_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscordDelivery" ADD CONSTRAINT "DiscordDelivery_integrationId_eventId_fkey" FOREIGN KEY ("integrationId", "eventId") REFERENCES "DiscordIntegration"("id", "eventId") ON DELETE CASCADE ON UPDATE CASCADE;
