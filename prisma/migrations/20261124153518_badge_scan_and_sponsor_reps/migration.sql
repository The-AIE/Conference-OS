-- Locks (#357 r4685328470, r4686314982): Prisma Migrate 7.10.1 sends these
-- statements one at a time with no transaction around them (checked with
-- statement logging), so each lock lasts only for its own statement. The Lead
-- unique index build blocks Lead writes while it runs, and the Lead foreign key
-- blocks Lead and Registration writes while it validates. Event's ALTER runs
-- last and, with constant defaults, changes only the catalog.
--
-- Partial failure (#357 r4687943045): with no transaction, a statement that
-- fails leaves every statement before it applied, and the migration is
-- recorded as failed. Recover by rolling forward: run the failed statement
-- and the rest of this file by hand, then
-- `prisma migrate resolve --applied 20261124153518_badge_scan_and_sponsor_reps`.
-- Rolling back can't work: ALTER TYPE ... ADD VALUE can't be undone, so a
-- re-run would stop at the first statement that already ran.

-- CreateEnum
CREATE TYPE "BadgeScanKind" AS ENUM ('ATTENDEE', 'SPONSOR');

-- AlterEnum
ALTER TYPE "LeadSource" ADD VALUE 'BADGE_SCAN';

-- CreateTable
CREATE TABLE "BadgeToken" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "jti" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "replacedById" TEXT,

    CONSTRAINT "BadgeToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventSponsorRep" (
    "id" TEXT NOT NULL,
    "eventSponsorId" TEXT NOT NULL,
    "clerkUserId" TEXT NOT NULL,
    "isSponsorAdmin" BOOLEAN NOT NULL DEFAULT false,
    "addedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "EventSponsorRep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BadgeScanDisclosure" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "scannedRegistrationId" TEXT,
    "scannerClerkUserId" TEXT NOT NULL,
    "eventSponsorId" TEXT,
    "sponsorId" TEXT,
    "kind" "BadgeScanKind" NOT NULL,
    "fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "hiddenAt" TIMESTAMP(3),

    CONSTRAINT "BadgeScanDisclosure_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
-- The target of BadgeToken's same-event foreign key (#357 r4691063812). Built
-- without CONCURRENTLY: it holds Registration writes only for the build, and
-- (id, eventId) can't collide because id is the primary key.
CREATE UNIQUE INDEX "Registration_id_eventId_key" ON "Registration"("id", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "BadgeToken_jti_key" ON "BadgeToken"("jti");

-- CreateIndex
CREATE INDEX "BadgeToken_registrationId_revokedAt_idx" ON "BadgeToken"("registrationId", "revokedAt");

-- CreateIndex
CREATE INDEX "BadgeToken_eventId_idx" ON "BadgeToken"("eventId");

-- CreateIndex
CREATE INDEX "BadgeToken_replacedById_idx" ON "BadgeToken"("replacedById");

-- CreateIndex
CREATE INDEX "EventSponsorRep_clerkUserId_idx" ON "EventSponsorRep"("clerkUserId");

-- CreateIndex
CREATE UNIQUE INDEX "EventSponsorRep_eventSponsorId_clerkUserId_key" ON "EventSponsorRep"("eventSponsorId", "clerkUserId");

-- CreateIndex
CREATE INDEX "BadgeScanDisclosure_eventId_idx" ON "BadgeScanDisclosure"("eventId");

-- CreateIndex
CREATE INDEX "BadgeScanDisclosure_scannedRegistrationId_idx" ON "BadgeScanDisclosure"("scannedRegistrationId");

-- CreateIndex
CREATE INDEX "BadgeScanDisclosure_eventSponsorId_idx" ON "BadgeScanDisclosure"("eventSponsorId");

-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "assignedAt" TIMESTAMP(3),
ADD COLUMN     "assignedToUserId" TEXT,
ADD COLUMN     "capturedByUserId" TEXT,
ADD COLUMN     "registrationId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Lead_registrationId_eventSponsorId_key" ON "Lead"("registrationId", "eventSponsorId");

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "Registration"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BadgeToken" ADD CONSTRAINT "BadgeToken_registrationId_eventId_fkey" FOREIGN KEY ("registrationId", "eventId") REFERENCES "Registration"("id", "eventId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BadgeToken" ADD CONSTRAINT "BadgeToken_replacedById_fkey" FOREIGN KEY ("replacedById") REFERENCES "BadgeToken"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventSponsorRep" ADD CONSTRAINT "EventSponsorRep_eventSponsorId_fkey" FOREIGN KEY ("eventSponsorId") REFERENCES "EventSponsor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BadgeScanDisclosure" ADD CONSTRAINT "BadgeScanDisclosure_scannedRegistrationId_fkey" FOREIGN KEY ("scannedRegistrationId") REFERENCES "Registration"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BadgeScanDisclosure" ADD CONSTRAINT "BadgeScanDisclosure_eventSponsorId_fkey" FOREIGN KEY ("eventSponsorId") REFERENCES "EventSponsor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BadgeToken" ADD CONSTRAINT "BadgeToken_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BadgeScanDisclosure" ADD CONSTRAINT "BadgeScanDisclosure_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateEnum
CREATE TYPE "BadgeScanMode" AS ENUM ('LEGACY', 'SIGNED');

-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "badgeScanEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "badgeScanMode" "BadgeScanMode" NOT NULL DEFAULT 'LEGACY';
