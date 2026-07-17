-- CreateEnum
CREATE TYPE "RoomType" AS ENUM ('MAIN_STAGE', 'BREAKOUT', 'WORKSHOP', 'KEYNOTE', 'EXPO', 'NETWORKING', 'GREEN_ROOM', 'REGISTRATION');

-- CreateEnum
CREATE TYPE "EventStatus" AS ENUM ('DRAFT', 'COMING_SOON', 'PUBLISHED', 'CANCELLED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "EventFormat" AS ENUM ('IN_PERSON', 'VIRTUAL', 'HYBRID');

-- CreateEnum
CREATE TYPE "EspProvider" AS ENUM ('BEEHIIV', 'KIT', 'MAILCHIMP', 'ACTIVECAMPAIGN', 'HUBSPOT', 'SENDGRID', 'CUSTOM');

-- CreateEnum
CREATE TYPE "WebinarProvider" AS ENUM ('LIVESTORM', 'ZOOM', 'YOUTUBE_LIVE', 'STREAMYARD', 'CUSTOM_RTMP');

-- CreateEnum
CREATE TYPE "RegistrationStatus" AS ENUM ('PENDING', 'CONFIRMED', 'CANCELLED', 'CHECKED_IN');

-- CreateEnum
CREATE TYPE "ScholarshipCategory" AS ENUM ('UNDERREPRESENTED_IN_TECH', 'VETERAN', 'MILITARY_FAMILY', 'STUDENT', 'CAREER_TRANSITION', 'NONPROFIT_PARTNER');

-- CreateEnum
CREATE TYPE "ScholarshipStatus" AS ENUM ('PENDING', 'APPROVED', 'DENIED', 'CODE_SENT', 'REGISTERED');

-- CreateEnum
CREATE TYPE "TalkFormat" AS ENUM ('KEYNOTE', 'SESSION', 'LIGHTNING', 'WORKSHOP', 'PANEL');

-- CreateEnum
CREATE TYPE "TalkLevel" AS ENUM ('BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'ALL_LEVELS');

-- CreateEnum
CREATE TYPE "CfpStatus" AS ENUM ('SUBMITTED', 'UNDER_REVIEW', 'ACCEPTED', 'DECLINED', 'WAITLISTED', 'WITHDRAWN', 'CONFIRMED', 'NO_SHOW');

-- CreateEnum
CREATE TYPE "SpeakerCommType" AS ENUM ('CFP_RECEIVED', 'CFP_UNDER_REVIEW', 'CFP_ACCEPTED', 'CFP_DECLINED', 'CFP_WAITLISTED', 'CONFIRM_ATTENDANCE', 'SESSION_DETAILS', 'LOGISTICS_REMINDER', 'TALK_PREP_CHECKLIST', 'SLIDE_SUBMISSION_REMINDER', 'FINAL_BRIEFING', 'DAY_BEFORE_REMINDER', 'MORNING_OF', 'POST_EVENT_THANKYOU', 'RECORDING_AVAILABLE', 'NEXT_CFP_INVITE', 'CUSTOM');

-- CreateEnum
CREATE TYPE "CommChannel" AS ENUM ('EMAIL');

-- CreateEnum
CREATE TYPE "CommStatus" AS ENUM ('PENDING', 'SCHEDULED', 'SENT', 'DELIVERED', 'OPENED', 'CLICKED', 'BOUNCED', 'FAILED');

-- CreateEnum
CREATE TYPE "SessionType" AS ENUM ('TALK', 'KEYNOTE', 'WORKSHOP', 'PANEL', 'BREAK', 'LUNCH', 'NETWORKING', 'LIGHTNING');

-- CreateEnum
CREATE TYPE "PromoterReportType" AS ENUM ('REGISTRATION_SUMMARY', 'TICKET_SALES', 'SCHOLARSHIP_SUMMARY', 'SPONSOR_SUMMARY', 'FULL_EVENT_REPORT', 'DAILY_UPDATE');

-- CreateEnum
CREATE TYPE "MessageRole" AS ENUM ('USER', 'ASSISTANT', 'SYSTEM');

-- CreateEnum
CREATE TYPE "VirtualSessionStatus" AS ENUM ('SCHEDULED', 'LIVE', 'ENDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ReviewSource" AS ENUM ('WEB', 'SMS');

-- CreateEnum
CREATE TYPE "ActorType" AS ENUM ('HUMAN', 'API_KEY', 'AGENT', 'SYSTEM');

-- CreateTable
CREATE TABLE "Venue" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "zip" TEXT,
    "country" TEXT NOT NULL DEFAULT 'US',
    "website" TEXT,
    "mapUrl" TEXT,
    "parkingInfo" TEXT,
    "accessibilityInfo" TEXT,
    "wifiNetwork" TEXT,
    "wifiPassword" TEXT,
    "emergencyContact" TEXT,
    "floorPlanUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Venue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Room" (
    "id" TEXT NOT NULL,
    "venueId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "capacity" INTEGER NOT NULL,
    "softCapacity" INTEGER,
    "roomType" "RoomType" NOT NULL DEFAULT 'BREAKOUT',
    "floor" TEXT,
    "building" TEXT,
    "avEquipment" JSONB,
    "accessibleEntrance" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Room_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Event" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "venueId" TEXT,
    "bannerUrl" TEXT,
    "websiteUrl" TEXT,
    "xHandle" TEXT,
    "linkedinUrl" TEXT,
    "hashtag" TEXT,
    "status" "EventStatus" NOT NULL DEFAULT 'DRAFT',
    "totalCapacity" INTEGER,
    "agentEnabled" BOOLEAN NOT NULL DEFAULT true,
    "agentName" TEXT NOT NULL DEFAULT 'Aiden',
    "agentContext" TEXT,
    "espProvider" "EspProvider",
    "espListId" TEXT,
    "espEnabled" BOOLEAN NOT NULL DEFAULT false,
    "cfpOpen" BOOLEAN NOT NULL DEFAULT false,
    "cfpCloseDate" TIMESTAMP(3),
    "scholarshipOpen" BOOLEAN NOT NULL DEFAULT false,
    "ticketSaleOpen" BOOLEAN NOT NULL DEFAULT false,
    "codeOfConduct" TEXT,
    "refundPolicy" TEXT,
    "privacyPolicy" TEXT,
    "photoPolicy" TEXT,
    "accessibilityPolicy" TEXT,
    "eventFormat" "EventFormat" NOT NULL DEFAULT 'IN_PERSON',
    "webinarProvider" "WebinarProvider",
    "webinarAccountId" TEXT,
    "webinarApiKey" TEXT,
    "earlyAccessEmails" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventPolicy" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "isPublished" BOOLEAN NOT NULL DEFAULT true,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketType" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "price" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "sold" INTEGER NOT NULL DEFAULT 0,
    "isScholarship" BOOLEAN NOT NULL DEFAULT false,
    "isComped" BOOLEAN NOT NULL DEFAULT false,
    "isVirtual" BOOLEAN NOT NULL DEFAULT false,
    "saleStartsAt" TIMESTAMP(3),
    "saleEndsAt" TIMESTAMP(3),
    "espTagId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Registration" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "ticketTypeId" TEXT NOT NULL,
    "clerkUserId" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "organization" TEXT,
    "jobTitle" TEXT,
    "xHandle" TEXT,
    "linkedinUrl" TEXT,
    "checkInAt" TIMESTAMP(3),
    "qrCode" TEXT NOT NULL,
    "stripePaymentId" TEXT,
    "discountCodeId" TEXT,
    "isScholarship" BOOLEAN NOT NULL DEFAULT false,
    "espSynced" BOOLEAN NOT NULL DEFAULT false,
    "status" "RegistrationStatus" NOT NULL DEFAULT 'CONFIRMED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Registration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiscountCode" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "discountPercent" INTEGER,
    "discountAmount" INTEGER,
    "maxUses" INTEGER,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "isScholarship" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DiscountCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScholarshipApplication" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "organization" TEXT,
    "category" "ScholarshipCategory" NOT NULL,
    "categoryDetail" TEXT,
    "careerSituation" TEXT NOT NULL,
    "whyAttending" TEXT NOT NULL,
    "linkedinUrl" TEXT,
    "xHandle" TEXT,
    "referredBy" TEXT,
    "status" "ScholarshipStatus" NOT NULL DEFAULT 'PENDING',
    "reviewedBy" TEXT,
    "reviewNotes" TEXT,
    "discountCodeId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScholarshipApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CfpSubmission" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "clerkUserId" TEXT,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "bio" TEXT NOT NULL,
    "photoUrl" TEXT,
    "organization" TEXT,
    "jobTitle" TEXT,
    "linkedinUrl" TEXT,
    "xHandle" TEXT,
    "websiteUrl" TEXT,
    "talkTitle" TEXT NOT NULL,
    "talkAbstract" TEXT NOT NULL,
    "talkFormat" "TalkFormat" NOT NULL,
    "talkLevel" "TalkLevel" NOT NULL,
    "trackPreference" TEXT,
    "slidesUrl" TEXT,
    "videoUrl" TEXT,
    "speakerNotes" TEXT,
    "travelNeeds" BOOLEAN NOT NULL DEFAULT false,
    "travelDetails" TEXT,
    "avNeeds" TEXT,
    "shirtSize" TEXT,
    "status" "CfpStatus" NOT NULL DEFAULT 'SUBMITTED',
    "sessionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CfpSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CfpScore" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "reviewerClerkId" TEXT NOT NULL,
    "relevance" INTEGER NOT NULL,
    "clarity" INTEGER NOT NULL,
    "speakerCred" INTEGER NOT NULL,
    "overall" INTEGER NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CfpScore_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SpeakerComm" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "cfpSubmissionId" TEXT,
    "recipientEmail" TEXT NOT NULL,
    "recipientName" TEXT NOT NULL,
    "commType" "SpeakerCommType" NOT NULL,
    "channel" "CommChannel" NOT NULL DEFAULT 'EMAIL',
    "subject" TEXT,
    "body" TEXT NOT NULL,
    "status" "CommStatus" NOT NULL DEFAULT 'PENDING',
    "sentAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3),
    "scheduledFor" TIMESTAMP(3),
    "triggeredBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpeakerComm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Track" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "roomId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "color" TEXT,

    CONSTRAINT "Track_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "trackId" TEXT,
    "roomId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "speakerName" TEXT,
    "speakerBio" TEXT,
    "speakerPhoto" TEXT,
    "speakerXHandle" TEXT,
    "speakerLinkedin" TEXT,
    "startTime" TIMESTAMP(3) NOT NULL,
    "endTime" TIMESTAMP(3) NOT NULL,
    "capacityOverride" INTEGER,
    "sessionType" "SessionType" NOT NULL DEFAULT 'TALK',
    "slidesUrl" TEXT,
    "recordingUrl" TEXT,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SponsorTier" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "price" INTEGER NOT NULL,
    "benefits" JSONB NOT NULL,
    "maxSponsors" INTEGER,
    "logoSize" TEXT NOT NULL,
    "boothIncluded" BOOLEAN NOT NULL DEFAULT false,
    "ticketsIncluded" INTEGER NOT NULL DEFAULT 0,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "SponsorTier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Sponsor" (
    "id" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "website" TEXT,
    "logoUrl" TEXT,
    "description" TEXT,
    "contactName" TEXT NOT NULL,
    "contactEmail" TEXT NOT NULL,
    "contactPhone" TEXT,
    "linkedinUrl" TEXT,
    "xHandle" TEXT,
    "clerkUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Sponsor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventSponsor" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "sponsorId" TEXT NOT NULL,
    "tierId" TEXT NOT NULL,
    "boothRoomId" TEXT,
    "boothNumber" TEXT,
    "boothLocation" TEXT,
    "logoUrl" TEXT,
    "customBenefits" JSONB,
    "contractUrl" TEXT,
    "paid" BOOLEAN NOT NULL DEFAULT false,
    "stripePaymentId" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventSponsor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EspSync" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "provider" "EspProvider" NOT NULL,
    "direction" TEXT NOT NULL,
    "recordType" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "espContactId" TEXT,
    "status" TEXT NOT NULL,
    "errorMessage" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EspSync_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PromoterReport" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "promoterName" TEXT NOT NULL,
    "promoterEmail" TEXT NOT NULL,
    "reportData" JSONB NOT NULL,
    "reportType" "PromoterReportType" NOT NULL,
    "periodStart" TIMESTAMP(3),
    "periodEnd" TIMESTAMP(3),
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "token" TEXT NOT NULL,

    CONSTRAINT "PromoterReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportChat" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "visitorEmail" TEXT,
    "visitorName" TEXT,
    "escalated" BOOLEAN NOT NULL DEFAULT false,
    "escalatedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "topic" TEXT,
    "sentiment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportChat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportMessage" (
    "id" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "role" "MessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FaqItem" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "category" TEXT,
    "isPublished" BOOLEAN NOT NULL DEFAULT true,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FaqItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL,
    "eventId" TEXT,
    "name" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "keyPrefix" TEXT NOT NULL,
    "scopes" TEXT[],
    "lastUsedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VirtualSession" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "provider" "WebinarProvider" NOT NULL,
    "externalId" TEXT,
    "joinUrl" TEXT,
    "hostUrl" TEXT,
    "registrationUrl" TEXT,
    "streamKey" TEXT,
    "streamUrl" TEXT,
    "youtubeVideoId" TEXT,
    "youtubeStreamKey" TEXT,
    "recordingUrl" TEXT,
    "status" "VirtualSessionStatus" NOT NULL DEFAULT 'SCHEDULED',
    "attendeeCount" INTEGER,
    "peakConcurrent" INTEGER,
    "avgWatchTime" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VirtualSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VirtualRegistration" (
    "id" TEXT NOT NULL,
    "virtualSessionId" TEXT NOT NULL,
    "registrationId" TEXT,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "organization" TEXT,
    "joinedAt" TIMESTAMP(3),
    "leftAt" TIMESTAMP(3),
    "watchTimeSeconds" INTEGER,
    "externalId" TEXT,
    "espSynced" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VirtualRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessionReview" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "attendeeName" TEXT,
    "status" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
    "isHighlighted" BOOLEAN NOT NULL DEFAULT false,
    "source" "ReviewSource" NOT NULL DEFAULT 'WEB',
    "registrationId" TEXT,
    "smsMessageId" TEXT,
    "clerkUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SessionReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "actorType" "ActorType" NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "diff" JSONB,
    "ip" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Event_slug_key" ON "Event"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Registration_qrCode_key" ON "Registration"("qrCode");

-- CreateIndex
CREATE UNIQUE INDEX "DiscountCode_code_key" ON "DiscountCode"("code");

-- CreateIndex
CREATE UNIQUE INDEX "CfpSubmission_sessionId_key" ON "CfpSubmission"("sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "CfpScore_submissionId_reviewerClerkId_key" ON "CfpScore"("submissionId", "reviewerClerkId");

-- CreateIndex
CREATE UNIQUE INDEX "PromoterReport_token_key" ON "PromoterReport"("token");

-- CreateIndex
CREATE UNIQUE INDEX "SupportChat_sessionId_key" ON "SupportChat"("sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_keyHash_key" ON "ApiKey"("keyHash");

-- CreateIndex
CREATE UNIQUE INDEX "VirtualSession_sessionId_key" ON "VirtualSession"("sessionId");

-- AddForeignKey
ALTER TABLE "Room" ADD CONSTRAINT "Room_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "Venue"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Event" ADD CONSTRAINT "Event_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "Venue"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventPolicy" ADD CONSTRAINT "EventPolicy_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketType" ADD CONSTRAINT "TicketType_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Registration" ADD CONSTRAINT "Registration_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Registration" ADD CONSTRAINT "Registration_ticketTypeId_fkey" FOREIGN KEY ("ticketTypeId") REFERENCES "TicketType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Registration" ADD CONSTRAINT "Registration_discountCodeId_fkey" FOREIGN KEY ("discountCodeId") REFERENCES "DiscountCode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiscountCode" ADD CONSTRAINT "DiscountCode_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScholarshipApplication" ADD CONSTRAINT "ScholarshipApplication_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScholarshipApplication" ADD CONSTRAINT "ScholarshipApplication_discountCodeId_fkey" FOREIGN KEY ("discountCodeId") REFERENCES "DiscountCode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CfpSubmission" ADD CONSTRAINT "CfpSubmission_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CfpSubmission" ADD CONSTRAINT "CfpSubmission_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CfpScore" ADD CONSTRAINT "CfpScore_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "CfpSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpeakerComm" ADD CONSTRAINT "SpeakerComm_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpeakerComm" ADD CONSTRAINT "SpeakerComm_cfpSubmissionId_fkey" FOREIGN KEY ("cfpSubmissionId") REFERENCES "CfpSubmission"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Track" ADD CONSTRAINT "Track_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Track" ADD CONSTRAINT "Track_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_trackId_fkey" FOREIGN KEY ("trackId") REFERENCES "Track"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventSponsor" ADD CONSTRAINT "EventSponsor_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventSponsor" ADD CONSTRAINT "EventSponsor_sponsorId_fkey" FOREIGN KEY ("sponsorId") REFERENCES "Sponsor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventSponsor" ADD CONSTRAINT "EventSponsor_tierId_fkey" FOREIGN KEY ("tierId") REFERENCES "SponsorTier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EspSync" ADD CONSTRAINT "EspSync_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromoterReport" ADD CONSTRAINT "PromoterReport_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportChat" ADD CONSTRAINT "SupportChat_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "SupportChat"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FaqItem" ADD CONSTRAINT "FaqItem_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VirtualSession" ADD CONSTRAINT "VirtualSession_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VirtualRegistration" ADD CONSTRAINT "VirtualRegistration_virtualSessionId_fkey" FOREIGN KEY ("virtualSessionId") REFERENCES "VirtualSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VirtualRegistration" ADD CONSTRAINT "VirtualRegistration_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "Registration"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionReview" ADD CONSTRAINT "SessionReview_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;
