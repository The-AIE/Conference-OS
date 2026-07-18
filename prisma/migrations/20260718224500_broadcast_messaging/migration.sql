-- Additive CI/future-environment migration for issue #152.
-- Production remains on the guarded db-push path documented in DEPLOYMENT.md;
-- do not run prisma migrate deploy there until issue #89 is resolved.

-- CreateEnum
CREATE TYPE "BroadcastChannel" AS ENUM ('EMAIL', 'SMS', 'BOTH');

-- CreateEnum
CREATE TYPE "BroadcastStatus" AS ENUM ('DRAFT', 'SENDING', 'SENT', 'PARTIAL', 'FAILED');

-- AlterEnum
ALTER TYPE "CommChannel" ADD VALUE 'BOTH';

-- AlterTable
ALTER TABLE "TicketType" ADD COLUMN "isVendor" BOOLEAN DEFAULT false;

-- AlterTable
ALTER TABLE "Registration" ADD COLUMN "phone" TEXT,
ADD COLUMN "smsConsent" BOOLEAN DEFAULT false,
ADD COLUMN "smsConsentAt" TIMESTAMP(3),
ADD COLUMN "smsConsentSource" TEXT;

-- CreateTable
CREATE TABLE "Broadcast" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "channel" "BroadcastChannel" NOT NULL DEFAULT 'EMAIL',
    "subject" TEXT,
    "body" TEXT NOT NULL,
    "smsBody" TEXT,
    "audience" JSONB NOT NULL,
    "audienceLabel" TEXT NOT NULL,
    "recipientCount" INTEGER NOT NULL DEFAULT 0,
    "emailSent" INTEGER NOT NULL DEFAULT 0,
    "smsSent" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "status" "BroadcastStatus" NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Broadcast_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BroadcastRecipient" (
    "id" TEXT NOT NULL,
    "broadcastId" TEXT NOT NULL,
    "registrationId" TEXT,
    "name" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "channel" "BroadcastChannel" NOT NULL,
    "status" "CommStatus" NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BroadcastRecipient_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Broadcast_requestId_key" ON "Broadcast"("requestId");

-- CreateIndex
CREATE INDEX "Broadcast_eventId_createdAt_idx" ON "Broadcast"("eventId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BroadcastRecipient_broadcastId_registrationId_channel_key" ON "BroadcastRecipient"("broadcastId", "registrationId", "channel");

-- CreateIndex
CREATE INDEX "BroadcastRecipient_broadcastId_idx" ON "BroadcastRecipient"("broadcastId");

-- AddForeignKey
ALTER TABLE "Broadcast" ADD CONSTRAINT "Broadcast_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BroadcastRecipient" ADD CONSTRAINT "BroadcastRecipient_broadcastId_fkey" FOREIGN KEY ("broadcastId") REFERENCES "Broadcast"("id") ON DELETE CASCADE ON UPDATE CASCADE;
