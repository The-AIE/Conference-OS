-- CreateEnum
CREATE TYPE "TicketRoleKind" AS ENUM ('ATTENDEE', 'VENDOR', 'VOLUNTEER', 'SPEAKER_GUEST');

-- AlterTable: ScholarshipApplication (#27)
ALTER TABLE "ScholarshipApplication" ADD COLUMN "selfIdGender" TEXT;
ALTER TABLE "ScholarshipApplication" ADD COLUMN "selfIdRaceEthnicity" TEXT;
ALTER TABLE "ScholarshipApplication" ADD COLUMN "selfIdDisability" TEXT;
ALTER TABLE "ScholarshipApplication" ADD COLUMN "employmentStatus" TEXT;

-- AlterTable: TicketType (#48)
ALTER TABLE "TicketType" ADD COLUMN "roleKind" "TicketRoleKind" NOT NULL DEFAULT 'ATTENDEE';

-- CreateTable: InviteList (#2)
CREATE TABLE "InviteList" (
    "id" TEXT NOT NULL, "eventId" TEXT NOT NULL, "name" TEXT NOT NULL, "source" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InviteList_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "InviteList_eventId_idx" ON "InviteList"("eventId");
ALTER TABLE "InviteList" ADD CONSTRAINT "InviteList_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable: Invitee (#2)
CREATE TABLE "Invitee" (
    "id" TEXT NOT NULL, "inviteListId" TEXT NOT NULL, "email" TEXT NOT NULL, "name" TEXT,
    "claimTokenHash" TEXT, "claimTokenExpiresAt" TIMESTAMP(3), "status" TEXT NOT NULL DEFAULT 'INVITED',
    "registrationId" TEXT, "invitedAt" TIMESTAMP(3), "openedAt" TIMESTAMP(3), "registeredAt" TIMESTAMP(3),
    "suppressed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Invitee_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Invitee_claimTokenHash_key" ON "Invitee"("claimTokenHash");
CREATE UNIQUE INDEX "Invitee_inviteListId_email_key" ON "Invitee"("inviteListId", "email");
CREATE INDEX "Invitee_inviteListId_idx" ON "Invitee"("inviteListId");
CREATE INDEX "Invitee_status_idx" ON "Invitee"("status");
ALTER TABLE "Invitee" ADD CONSTRAINT "Invitee_inviteListId_fkey" FOREIGN KEY ("inviteListId") REFERENCES "InviteList"("id") ON DELETE CASCADE ON UPDATE CASCADE;
