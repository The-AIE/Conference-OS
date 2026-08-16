-- #1222 Partner/sponsor onboarding invite tracking.
-- Additive only: new enums + table + indexes + FKs.
-- Clerk owns the single-use expiring credential (application invitation
-- or sign-in token). This table binds that Clerk object to an EXISTING
-- Sponsor / EventSponsor and holds wizard state. No token/ticket/URL
-- columns — those never persist in application storage.

-- CreateEnum
CREATE TYPE "PartnerOnboardingInviteStatus" AS ENUM ('PENDING', 'REDEEMED', 'EXPIRED', 'REVOKED');

-- CreateEnum
CREATE TYPE "PartnerOnboardingClerkKind" AS ENUM ('INVITATION', 'SIGN_IN_TOKEN');

-- CreateTable
CREATE TABLE "PartnerOnboardingInvite" (
    "id" TEXT NOT NULL,
    "sponsorId" TEXT NOT NULL,
    "eventSponsorId" TEXT,
    "email" TEXT NOT NULL,
    "clerkKind" "PartnerOnboardingClerkKind" NOT NULL,
    "clerkInvitationId" TEXT,
    "clerkSignInTokenId" TEXT,
    "clerkUserId" TEXT,
    "status" "PartnerOnboardingInviteStatus" NOT NULL DEFAULT 'PENDING',
    "wizardStep" TEXT NOT NULL DEFAULT 'profile',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "redeemedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "issuedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerOnboardingInvite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PartnerOnboardingInvite_clerkInvitationId_key" ON "PartnerOnboardingInvite"("clerkInvitationId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerOnboardingInvite_clerkSignInTokenId_key" ON "PartnerOnboardingInvite"("clerkSignInTokenId");

-- CreateIndex
CREATE INDEX "PartnerOnboardingInvite_email_createdAt_idx" ON "PartnerOnboardingInvite"("email", "createdAt");

-- CreateIndex
CREATE INDEX "PartnerOnboardingInvite_sponsorId_status_idx" ON "PartnerOnboardingInvite"("sponsorId", "status");

-- CreateIndex
CREATE INDEX "PartnerOnboardingInvite_eventSponsorId_idx" ON "PartnerOnboardingInvite"("eventSponsorId");

-- CreateIndex
CREATE INDEX "PartnerOnboardingInvite_status_expiresAt_idx" ON "PartnerOnboardingInvite"("status", "expiresAt");

-- AddForeignKey
ALTER TABLE "PartnerOnboardingInvite" ADD CONSTRAINT "PartnerOnboardingInvite_sponsorId_fkey" FOREIGN KEY ("sponsorId") REFERENCES "Sponsor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerOnboardingInvite" ADD CONSTRAINT "PartnerOnboardingInvite_eventSponsorId_fkey" FOREIGN KEY ("eventSponsorId") REFERENCES "EventSponsor"("id") ON DELETE SET NULL ON UPDATE CASCADE;
