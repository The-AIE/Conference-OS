-- CreateEnum
CREATE TYPE "EventType" AS ENUM ('CONFERENCE', 'VIRTUAL', 'DINNER', 'COHORT', 'DESTINATION');

-- CreateEnum
CREATE TYPE "SessionSignupStatus" AS ENUM ('SIGNED_UP', 'WAITLISTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CompTicketStatus" AS ENUM ('ALLOCATED', 'SENT', 'CLAIMED', 'REVOKED');

-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "eventType" "EventType" NOT NULL DEFAULT 'CONFERENCE';

-- AlterTable
ALTER TABLE "Registration" ADD COLUMN     "emailVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "emailVerifyExpiresAt" TIMESTAMP(3),
ADD COLUMN     "emailVerifyTokenHash" TEXT,
ADD COLUMN     "phoneVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "phoneVerifyCodeHash" TEXT,
ADD COLUMN     "phoneVerifyExpiresAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "SessionSignup" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "registrationId" TEXT,
    "clerkUserId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "status" "SessionSignupStatus" NOT NULL DEFAULT 'SIGNED_UP',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SessionSignup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SponsorCompTicket" (
    "id" TEXT NOT NULL,
    "eventSponsorId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "ticketTypeId" TEXT,
    "claimTokenHash" TEXT NOT NULL,
    "claimTokenExpiresAt" TIMESTAMP(3),
    "claimedByEmail" TEXT,
    "claimedByRegistrationId" TEXT,
    "status" "CompTicketStatus" NOT NULL DEFAULT 'ALLOCATED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SponsorCompTicket_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SessionSignup_sessionId_status_idx" ON "SessionSignup"("sessionId", "status");

-- CreateIndex
CREATE INDEX "SessionSignup_eventId_idx" ON "SessionSignup"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "SponsorCompTicket_claimTokenHash_key" ON "SponsorCompTicket"("claimTokenHash");

-- CreateIndex
CREATE INDEX "SponsorCompTicket_eventSponsorId_idx" ON "SponsorCompTicket"("eventSponsorId");

-- CreateIndex
CREATE INDEX "SponsorCompTicket_eventId_status_idx" ON "SponsorCompTicket"("eventId", "status");

-- AddForeignKey
ALTER TABLE "SessionSignup" ADD CONSTRAINT "SessionSignup_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionSignup" ADD CONSTRAINT "SessionSignup_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SponsorCompTicket" ADD CONSTRAINT "SponsorCompTicket_eventSponsorId_fkey" FOREIGN KEY ("eventSponsorId") REFERENCES "EventSponsor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SponsorCompTicket" ADD CONSTRAINT "SponsorCompTicket_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

