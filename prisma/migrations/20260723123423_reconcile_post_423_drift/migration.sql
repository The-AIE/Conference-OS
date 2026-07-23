-- CreateEnum
CREATE TYPE "DirectoryContactPolicy" AS ENUM ('EVERYONE', 'MUTUAL_ONLY', 'NOBODY');

-- CreateEnum
CREATE TYPE "AttendeeMessageStatus" AS ENUM ('PENDING', 'DELIVERED', 'FAILED', 'BLOCKED');

-- CreateEnum
CREATE TYPE "CrmSubjectKind" AS ENUM ('REGISTRATION', 'SPEAKER', 'SPONSOR_CONTACT', 'EVENT_SPONSOR', 'VENDOR', 'VOLUNTEER');

-- CreateEnum
CREATE TYPE "CrmPipelineStage" AS ENUM ('PROSPECT', 'COMMITTED', 'PAID');

-- CreateEnum
CREATE TYPE "PullQuoteStatus" AS ENUM ('CANDIDATE', 'SELECTED', 'PUBLISHED', 'REJECTED');

-- AlterTable
ALTER TABLE "ApiKey" ADD COLUMN     "mcpRole" TEXT;

-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "features" JSONB;

-- AlterTable
ALTER TABLE "EventSponsor" ADD COLUMN     "pipelineStage" "CrmPipelineStage";

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "newsletterSummary" TEXT,
ADD COLUMN     "recapAiGeneratedAt" TIMESTAMP(3),
ADD COLUMN     "recapPublished" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "recapSummary" TEXT;

-- CreateTable
CREATE TABLE "DirectoryProfile" (
    "id" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "visible" BOOLEAN NOT NULL DEFAULT false,
    "fieldVisibility" JSONB NOT NULL DEFAULT '{}',
    "contactPolicy" "DirectoryContactPolicy" NOT NULL DEFAULT 'NOBODY',
    "bio" TEXT,
    "interests" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "photoUrl" TEXT,
    "xHandle" TEXT,
    "linkedinUrl" TEXT,
    "websiteUrl" TEXT,
    "githubUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DirectoryProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AttendeeMessage" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "fromRegistrationId" TEXT NOT NULL,
    "toRegistrationId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "AttendeeMessageStatus" NOT NULL DEFAULT 'PENDING',
    "inReplyToId" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AttendeeMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdAssetSet" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "intent" TEXT NOT NULL,
    "landingTarget" TEXT NOT NULL,
    "channelHint" TEXT NOT NULL DEFAULT 'generic',
    "brief" TEXT,
    "utmSource" TEXT NOT NULL,
    "utmMedium" TEXT NOT NULL,
    "utmCampaign" TEXT NOT NULL,
    "copySource" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT,
    "packageJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdAssetSet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdAssetVariant" (
    "id" TEXT NOT NULL,
    "assetSetId" TEXT NOT NULL,
    "variantIndex" INTEGER NOT NULL,
    "headline" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "cta" TEXT NOT NULL,
    "imageUrl" TEXT,
    "imagePrompt" TEXT,
    "imageProvider" TEXT,
    "imageAlt" TEXT,
    "landingUrl" TEXT NOT NULL,
    "utmSource" TEXT NOT NULL,
    "utmMedium" TEXT NOT NULL,
    "utmCampaign" TEXT NOT NULL,
    "utmContent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdAssetVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmNote" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "subjectKind" "CrmSubjectKind" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdByClerkId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmTask" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "subjectKind" "CrmSubjectKind" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdByClerkId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmTag" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmTag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmTagAssignment" (
    "id" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "subjectKind" "CrmSubjectKind" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmTagAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmActivity" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "subjectKind" "CrmSubjectKind" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "payload" JSONB,
    "actorClerkId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmActivity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PushSubscription" (
    "id" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "email" TEXT,
    "clerkUserId" TEXT,
    "registrationId" TEXT,
    "userAgent" TEXT,
    "expirationTime" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessionPullQuote" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "quoteText" TEXT NOT NULL,
    "speakerName" TEXT,
    "status" "PullQuoteStatus" NOT NULL DEFAULT 'CANDIDATE',
    "source" TEXT NOT NULL DEFAULT 'AI',
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "sourceExcerpt" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SessionPullQuote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DirectoryProfile_registrationId_key" ON "DirectoryProfile"("registrationId");

-- CreateIndex
CREATE INDEX "DirectoryProfile_eventId_visible_idx" ON "DirectoryProfile"("eventId", "visible");

-- CreateIndex
CREATE INDEX "DirectoryProfile_eventId_contactPolicy_idx" ON "DirectoryProfile"("eventId", "contactPolicy");

-- CreateIndex
CREATE INDEX "AttendeeMessage_eventId_toRegistrationId_createdAt_idx" ON "AttendeeMessage"("eventId", "toRegistrationId", "createdAt");

-- CreateIndex
CREATE INDEX "AttendeeMessage_eventId_fromRegistrationId_createdAt_idx" ON "AttendeeMessage"("eventId", "fromRegistrationId", "createdAt");

-- CreateIndex
CREATE INDEX "AttendeeMessage_fromRegistrationId_toRegistrationId_idx" ON "AttendeeMessage"("fromRegistrationId", "toRegistrationId");

-- CreateIndex
CREATE INDEX "AttendeeMessage_toRegistrationId_status_idx" ON "AttendeeMessage"("toRegistrationId", "status");

-- CreateIndex
CREATE INDEX "AttendeeMessage_inReplyToId_idx" ON "AttendeeMessage"("inReplyToId");

-- CreateIndex
CREATE INDEX "AdAssetSet_eventId_idx" ON "AdAssetSet"("eventId");

-- CreateIndex
CREATE INDEX "AdAssetSet_eventId_createdAt_idx" ON "AdAssetSet"("eventId", "createdAt");

-- CreateIndex
CREATE INDEX "AdAssetVariant_assetSetId_idx" ON "AdAssetVariant"("assetSetId");

-- CreateIndex
CREATE UNIQUE INDEX "AdAssetVariant_assetSetId_variantIndex_key" ON "AdAssetVariant"("assetSetId", "variantIndex");

-- CreateIndex
CREATE INDEX "CrmNote_eventId_subjectKind_subjectId_idx" ON "CrmNote"("eventId", "subjectKind", "subjectId");

-- CreateIndex
CREATE INDEX "CrmNote_eventId_createdAt_idx" ON "CrmNote"("eventId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmTask_eventId_subjectKind_subjectId_idx" ON "CrmTask"("eventId", "subjectKind", "subjectId");

-- CreateIndex
CREATE INDEX "CrmTask_eventId_completedAt_dueAt_idx" ON "CrmTask"("eventId", "completedAt", "dueAt");

-- CreateIndex
CREATE INDEX "CrmTag_eventId_idx" ON "CrmTag"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmTag_eventId_name_key" ON "CrmTag"("eventId", "name");

-- CreateIndex
CREATE INDEX "CrmTagAssignment_eventId_subjectKind_subjectId_idx" ON "CrmTagAssignment"("eventId", "subjectKind", "subjectId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmTagAssignment_tagId_subjectKind_subjectId_key" ON "CrmTagAssignment"("tagId", "subjectKind", "subjectId");

-- CreateIndex
CREATE INDEX "CrmActivity_eventId_subjectKind_subjectId_createdAt_idx" ON "CrmActivity"("eventId", "subjectKind", "subjectId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");

-- CreateIndex
CREATE INDEX "PushSubscription_email_idx" ON "PushSubscription"("email");

-- CreateIndex
CREATE INDEX "PushSubscription_clerkUserId_idx" ON "PushSubscription"("clerkUserId");

-- CreateIndex
CREATE INDEX "PushSubscription_registrationId_idx" ON "PushSubscription"("registrationId");

-- CreateIndex
CREATE INDEX "SessionPullQuote_sessionId_status_idx" ON "SessionPullQuote"("sessionId", "status");

-- CreateIndex
CREATE INDEX "SessionPullQuote_eventId_status_idx" ON "SessionPullQuote"("eventId", "status");

-- CreateIndex
CREATE INDEX "SessionPullQuote_sessionId_displayOrder_idx" ON "SessionPullQuote"("sessionId", "displayOrder");

-- AddForeignKey
ALTER TABLE "DirectoryProfile" ADD CONSTRAINT "DirectoryProfile_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DirectoryProfile" ADD CONSTRAINT "DirectoryProfile_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendeeMessage" ADD CONSTRAINT "AttendeeMessage_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendeeMessage" ADD CONSTRAINT "AttendeeMessage_fromRegistrationId_fkey" FOREIGN KEY ("fromRegistrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendeeMessage" ADD CONSTRAINT "AttendeeMessage_toRegistrationId_fkey" FOREIGN KEY ("toRegistrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendeeMessage" ADD CONSTRAINT "AttendeeMessage_inReplyToId_fkey" FOREIGN KEY ("inReplyToId") REFERENCES "AttendeeMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdAssetSet" ADD CONSTRAINT "AdAssetSet_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdAssetVariant" ADD CONSTRAINT "AdAssetVariant_assetSetId_fkey" FOREIGN KEY ("assetSetId") REFERENCES "AdAssetSet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmNote" ADD CONSTRAINT "CrmNote_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTask" ADD CONSTRAINT "CrmTask_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTag" ADD CONSTRAINT "CrmTag_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTagAssignment" ADD CONSTRAINT "CrmTagAssignment_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "CrmTag"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmActivity" ADD CONSTRAINT "CrmActivity_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionPullQuote" ADD CONSTRAINT "SessionPullQuote_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionPullQuote" ADD CONSTRAINT "SessionPullQuote_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;
