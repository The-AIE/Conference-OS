-- CreateEnum
CREATE TYPE "VolunteerProfileStatus" AS ENUM ('INTERESTED', 'CONTACTED', 'APPROVED', 'DECLINED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "VolunteerBenefitGrantStatus" AS ENUM ('PENDING', 'FULFILLED');

-- CreateTable
CREATE TABLE "VolunteerProgram" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "signupOpen" BOOLEAN NOT NULL DEFAULT true,
    "deadline" TIMESTAMP(3),
    "intro" TEXT NOT NULL DEFAULT '',
    "eligibility" TEXT NOT NULL DEFAULT '',
    "interests" JSONB NOT NULL DEFAULT '[]',
    "benefits" JSONB NOT NULL DEFAULT '[]',
    "waiverRequired" BOOLEAN NOT NULL DEFAULT false,
    "currentWaiverVersionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VolunteerProgram_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VolunteerProfile" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "emailNormalized" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "interests" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "availability" TEXT NOT NULL DEFAULT '',
    "skills" TEXT NOT NULL DEFAULT '',
    "otherHelp" TEXT NOT NULL DEFAULT '',
    "internalNotes" TEXT NOT NULL DEFAULT '',
    "status" "VolunteerProfileStatus" NOT NULL DEFAULT 'INTERESTED',
    "statusUpdatedAt" TIMESTAMP(3),
    "statusUpdatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VolunteerProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VolunteerWaiverVersion" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "textSha256" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    "approvedById" TEXT,

    CONSTRAINT "VolunteerWaiverVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VolunteerWaiverAcceptance" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "waiverVersionId" TEXT NOT NULL,
    "textSnapshot" TEXT NOT NULL,
    "textSha256" TEXT NOT NULL,
    "typedName" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VolunteerWaiverAcceptance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VolunteerBenefitGrant" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "benefitKey" TEXT NOT NULL,
    "labelSnapshot" TEXT NOT NULL,
    "conditionsSnapshot" TEXT NOT NULL,
    "status" "VolunteerBenefitGrantStatus" NOT NULL DEFAULT 'PENDING',
    "fulfilledAt" TIMESTAMP(3),
    "fulfilledById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VolunteerBenefitGrant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VolunteerProgram_eventId_key" ON "VolunteerProgram"("eventId");

-- CreateIndex
CREATE INDEX "VolunteerProfile_eventId_status_idx" ON "VolunteerProfile"("eventId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "VolunteerProfile_eventId_emailNormalized_key" ON "VolunteerProfile"("eventId", "emailNormalized");

-- CreateIndex
CREATE UNIQUE INDEX "VolunteerWaiverVersion_eventId_version_key" ON "VolunteerWaiverVersion"("eventId", "version");

-- CreateIndex
CREATE INDEX "VolunteerWaiverAcceptance_eventId_idx" ON "VolunteerWaiverAcceptance"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "VolunteerWaiverAcceptance_profileId_waiverVersionId_key" ON "VolunteerWaiverAcceptance"("profileId", "waiverVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "VolunteerBenefitGrant_profileId_benefitKey_key" ON "VolunteerBenefitGrant"("profileId", "benefitKey");

-- AddForeignKey
ALTER TABLE "VolunteerProgram" ADD CONSTRAINT "VolunteerProgram_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VolunteerProgram" ADD CONSTRAINT "VolunteerProgram_currentWaiverVersionId_fkey" FOREIGN KEY ("currentWaiverVersionId") REFERENCES "VolunteerWaiverVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VolunteerProfile" ADD CONSTRAINT "VolunteerProfile_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VolunteerWaiverVersion" ADD CONSTRAINT "VolunteerWaiverVersion_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VolunteerWaiverAcceptance" ADD CONSTRAINT "VolunteerWaiverAcceptance_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VolunteerWaiverAcceptance" ADD CONSTRAINT "VolunteerWaiverAcceptance_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "VolunteerProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VolunteerWaiverAcceptance" ADD CONSTRAINT "VolunteerWaiverAcceptance_waiverVersionId_fkey" FOREIGN KEY ("waiverVersionId") REFERENCES "VolunteerWaiverVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VolunteerBenefitGrant" ADD CONSTRAINT "VolunteerBenefitGrant_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "VolunteerProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
