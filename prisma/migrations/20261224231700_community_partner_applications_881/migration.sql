-- CreateEnum
CREATE TYPE "CommunityPartnerApplicationStatus" AS ENUM ('PENDING', 'APPROVED', 'DECLINED');

-- CreateEnum
CREATE TYPE "CommunityPartnerDeliveryState" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'FAILED');

-- CreateTable
CREATE TABLE "CommunityPartnerApplication" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "retryKey" TEXT NOT NULL,
    "groupName" TEXT NOT NULL,
    "website" TEXT,
    "description" TEXT,
    "status" "CommunityPartnerApplicationStatus" NOT NULL DEFAULT 'PENDING',
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "eventSponsorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommunityPartnerApplication_retry_key" CHECK ("retryKey" ~ '^[^[:space:]]+$'),
    CONSTRAINT "CommunityPartnerApplication_decision" CHECK (
        ("status" = 'PENDING' AND "reviewedBy" IS NULL AND "reviewedAt" IS NULL)
        OR ("status" <> 'PENDING' AND "reviewedBy" IS NOT NULL AND "reviewedBy" ~ '[^[:space:]]' AND "reviewedAt" IS NOT NULL)
    ),
    CONSTRAINT "CommunityPartnerApplication_approved_link" CHECK ("eventSponsorId" IS NULL OR "status" = 'APPROVED'),
    CONSTRAINT "CommunityPartnerApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunityPartnerOrganizer" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "inviteId" TEXT,
    "deliveryState" "CommunityPartnerDeliveryState",
    "deliveryClaimedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    -- Enforce canonical storage before applying the per-application unique key.
    -- Use Unicode case mapping even on databases initialized in the C locale.
    CONSTRAINT "CommunityPartnerOrganizer_canonical_email" CHECK (
        "email" = lower("email" COLLATE "und-x-icu")
        AND "email" COLLATE "und-x-icu" !~ U&'[[:space:]\00A0\2007\202F\FEFF]'
        AND "email" ~ '^[^@]+@[^@]+[.][^@]+$'
    ),
    CONSTRAINT "CommunityPartnerOrganizer_claim" CHECK (
        ("deliveryState" IS NOT DISTINCT FROM 'SENDING') = ("deliveryClaimedAt" IS NOT NULL)
    ),
    CONSTRAINT "CommunityPartnerOrganizer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CommunityPartnerApplication_eventId_status_idx" ON "CommunityPartnerApplication"("eventId", "status");

-- CreateIndex
CREATE INDEX "CommunityPartnerApplication_eventSponsorId_eventId_idx" ON "CommunityPartnerApplication"("eventSponsorId", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunityPartnerApplication_eventId_retryKey_key" ON "CommunityPartnerApplication"("eventId", "retryKey");

-- CreateIndex
CREATE UNIQUE INDEX "CommunityPartnerOrganizer_inviteId_key" ON "CommunityPartnerOrganizer"("inviteId");

-- CreateIndex
CREATE INDEX "CommunityPartnerOrganizer_deliveryState_deliveryClaimedAt_idx" ON "CommunityPartnerOrganizer"("deliveryState", "deliveryClaimedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CommunityPartnerOrganizer_applicationId_email_key" ON "CommunityPartnerOrganizer"("applicationId", "email");

-- AddForeignKey
ALTER TABLE "CommunityPartnerApplication" ADD CONSTRAINT "CommunityPartnerApplication_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityPartnerApplication" ADD CONSTRAINT "CommunityPartnerApplication_eventSponsorId_eventId_fkey" FOREIGN KEY ("eventSponsorId", "eventId") REFERENCES "EventSponsor"("id", "eventId") ON DELETE SET NULL ("eventSponsorId") ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CommunityPartnerOrganizer" ADD CONSTRAINT "CommunityPartnerOrganizer_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "CommunityPartnerApplication"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityPartnerOrganizer" ADD CONSTRAINT "CommunityPartnerOrganizer_inviteId_fkey" FOREIGN KEY ("inviteId") REFERENCES "PartnerOnboardingInvite"("id") ON DELETE SET NULL ON UPDATE CASCADE;
