-- CreateEnum
CREATE TYPE "CreditBodyKind" AS ENUM ('SHRM', 'PMI', 'ISACA', 'NASBA', 'NC_CLE', 'IACET', 'OTHER');

-- CreateEnum
CREATE TYPE "CeProgramStatus" AS ENUM ('DRAFT', 'READY', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "CeProgramRoleKind" AS ENUM ('PROGRAM_ADMIN', 'CONTENT_REVIEWER', 'EVENT_MONITOR', 'PRIVACY_OWNER');

-- CreateTable
CREATE TABLE "CeProgram" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "CeProgramStatus" NOT NULL DEFAULT 'DRAFT',
    "preflightJson" JSONB,
    "attendeeCopy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CeProgram_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CeProviderApproval" (
    "id" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "body" "CreditBodyKind" NOT NULL,
    "bodyName" TEXT,
    "providerLegalName" TEXT NOT NULL,
    "providerExternalId" TEXT,
    "activityExternalId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PLANNED',
    "approvedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "applicationDeadline" TIMESTAMP(3),
    "reportingDeadline" TIMESTAMP(3),
    "evidenceUrl" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CeProviderApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CeProgramRole" (
    "id" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "role" "CeProgramRoleKind" NOT NULL,
    "email" TEXT NOT NULL,
    "clerkUserId" TEXT,
    "name" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CeProgramRole_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CeParticipantProfile" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "profession" TEXT,
    "jurisdiction" TEXT,
    "requestedBodies" "CreditBodyKind"[] DEFAULT ARRAY[]::"CreditBodyKind"[],
    "licenseIdsJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CeParticipantProfile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CeProgram_eventId_status_idx" ON "CeProgram"("eventId", "status");

-- CreateIndex
CREATE INDEX "CeProviderApproval_programId_body_idx" ON "CeProviderApproval"("programId", "body");

-- CreateIndex
CREATE INDEX "CeProviderApproval_status_expiresAt_idx" ON "CeProviderApproval"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "CeProgramRole_programId_idx" ON "CeProgramRole"("programId");

-- CreateIndex
CREATE UNIQUE INDEX "CeProgramRole_programId_role_email_key" ON "CeProgramRole"("programId", "role", "email");

-- CreateIndex
CREATE UNIQUE INDEX "CeParticipantProfile_registrationId_key" ON "CeParticipantProfile"("registrationId");

-- CreateIndex
CREATE INDEX "CeParticipantProfile_eventId_idx" ON "CeParticipantProfile"("eventId");

-- AddForeignKey
ALTER TABLE "CeProgram" ADD CONSTRAINT "CeProgram_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CeProviderApproval" ADD CONSTRAINT "CeProviderApproval_programId_fkey" FOREIGN KEY ("programId") REFERENCES "CeProgram"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CeProgramRole" ADD CONSTRAINT "CeProgramRole_programId_fkey" FOREIGN KEY ("programId") REFERENCES "CeProgram"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CeParticipantProfile" ADD CONSTRAINT "CeParticipantProfile_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CeParticipantProfile" ADD CONSTRAINT "CeParticipantProfile_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "Registration"("id") ON DELETE CASCADE ON UPDATE CASCADE;
