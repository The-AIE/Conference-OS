-- CreateEnum
CREATE TYPE "VolunteerSignupStatus" AS ENUM ('SIGNED_UP', 'CONFIRMED', 'CANCELLED');

-- CreateTable
CREATE TABLE "VolunteerNeed" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "slotsNeeded" INTEGER,
    "location" TEXT,
    "startTime" TIMESTAMP(3),
    "endTime" TIMESTAMP(3),
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "isPublished" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VolunteerNeed_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VolunteerSignup" (
    "id" TEXT NOT NULL,
    "needId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "clerkUserId" TEXT,
    "notes" TEXT,
    "status" "VolunteerSignupStatus" NOT NULL DEFAULT 'SIGNED_UP',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VolunteerSignup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VolunteerNeed_eventId_idx" ON "VolunteerNeed"("eventId");

-- CreateIndex
CREATE INDEX "VolunteerSignup_eventId_idx" ON "VolunteerSignup"("eventId");

-- CreateIndex
CREATE INDEX "VolunteerSignup_needId_idx" ON "VolunteerSignup"("needId");

-- AddForeignKey
ALTER TABLE "VolunteerNeed" ADD CONSTRAINT "VolunteerNeed_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VolunteerSignup" ADD CONSTRAINT "VolunteerSignup_needId_fkey" FOREIGN KEY ("needId") REFERENCES "VolunteerNeed"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VolunteerSignup" ADD CONSTRAINT "VolunteerSignup_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

