-- #791: MediaRegistration application + organizer approval queue.
-- Additive only. Mirrors ScholarshipApplication's review spine without
-- ticket inventory, affiliate quotas, or registration conversion.

-- CreateEnum
CREATE TYPE "MediaRegistrationStatus" AS ENUM ('SUBMITTED', 'APPROVED', 'DENIED');

-- CreateTable
CREATE TABLE "MediaRegistration" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "outlet" TEXT NOT NULL,
    "roleTitle" TEXT NOT NULL,
    "portfolioUrl" TEXT,
    "coverageIntent" TEXT NOT NULL,
    "datesAttending" TEXT NOT NULL,
    "status" "MediaRegistrationStatus" NOT NULL DEFAULT 'SUBMITTED',
    "reviewedBy" TEXT,
    "reviewNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MediaRegistration_eventId_status_idx" ON "MediaRegistration"("eventId", "status");

-- CreateIndex
CREATE INDEX "MediaRegistration_eventId_createdAt_idx" ON "MediaRegistration"("eventId", "createdAt");

-- CreateIndex
CREATE INDEX "MediaRegistration_eventId_email_idx" ON "MediaRegistration"("eventId", "email");

-- AddForeignKey
ALTER TABLE "MediaRegistration" ADD CONSTRAINT "MediaRegistration_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
