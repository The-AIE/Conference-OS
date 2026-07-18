-- CreateEnum
CREATE TYPE "SponsorTierKind" AS ENUM ('LEVEL', 'ORGANIZING');

-- CreateEnum
CREATE TYPE "BoothStatus" AS ENUM ('AVAILABLE', 'HELD', 'ASSIGNED', 'BLOCKED');

-- CreateEnum
CREATE TYPE "AssetKind" AS ENUM ('IMAGE', 'VIDEO', 'PDF', 'LINK');

-- AlterTable
ALTER TABLE "SponsorTier" ADD COLUMN     "boothSizeOptions" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "description" TEXT,
ADD COLUMN     "emailMailings" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "eventId" TEXT,
ADD COLUMN     "isPublished" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "kind" "SponsorTierKind" NOT NULL DEFAULT 'LEVEL';

-- CreateTable
CREATE TABLE "SponsorBenefit" (
    "id" TEXT NOT NULL,
    "tierId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" INTEGER,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "SponsorBenefit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SponsorBenefitStatus" (
    "id" TEXT NOT NULL,
    "eventSponsorId" TEXT NOT NULL,
    "benefitId" TEXT NOT NULL,
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "completedAt" TIMESTAMP(3),
    "completedBy" TEXT,
    "notes" TEXT,

    CONSTRAINT "SponsorBenefitStatus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SponsorAddOn" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "price" INTEGER NOT NULL,
    "inventory" INTEGER NOT NULL DEFAULT 1,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "SponsorAddOn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventSponsorAddOn" (
    "id" TEXT NOT NULL,
    "eventSponsorId" TEXT NOT NULL,
    "addOnId" TEXT NOT NULL,
    "paid" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventSponsorAddOn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BoothSpace" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "boothNumber" TEXT NOT NULL,
    "sizeLabel" TEXT NOT NULL,
    "geometry" JSONB,
    "mapUrl" TEXT,
    "tierIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "BoothStatus" NOT NULL DEFAULT 'AVAILABLE',
    "eventSponsorId" TEXT,
    "heldUntil" TIMESTAMP(3),
    "price" INTEGER,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BoothSpace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VirtualBooth" (
    "id" TEXT NOT NULL,
    "eventSponsorId" TEXT NOT NULL,
    "headline" TEXT,
    "body" TEXT,
    "videoUrl" TEXT,
    "isPublished" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VirtualBooth_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VirtualBoothAsset" (
    "id" TEXT NOT NULL,
    "boothId" TEXT NOT NULL,
    "kind" "AssetKind" NOT NULL DEFAULT 'IMAGE',
    "title" TEXT,
    "url" TEXT NOT NULL,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "VirtualBoothAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VirtualBoothOffer" (
    "id" TEXT NOT NULL,
    "boothId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "url" TEXT NOT NULL,
    "ctaLabel" TEXT NOT NULL DEFAULT 'Learn more',
    "displayOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "VirtualBoothOffer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SponsorBenefitStatus_eventSponsorId_benefitId_key" ON "SponsorBenefitStatus"("eventSponsorId", "benefitId");

-- CreateIndex
CREATE UNIQUE INDEX "EventSponsorAddOn_eventSponsorId_addOnId_key" ON "EventSponsorAddOn"("eventSponsorId", "addOnId");

-- CreateIndex
CREATE INDEX "BoothSpace_eventId_status_idx" ON "BoothSpace"("eventId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "BoothSpace_eventId_boothNumber_key" ON "BoothSpace"("eventId", "boothNumber");

-- CreateIndex
CREATE UNIQUE INDEX "VirtualBooth_eventSponsorId_key" ON "VirtualBooth"("eventSponsorId");

-- AddForeignKey
ALTER TABLE "SponsorTier" ADD CONSTRAINT "SponsorTier_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SponsorBenefit" ADD CONSTRAINT "SponsorBenefit_tierId_fkey" FOREIGN KEY ("tierId") REFERENCES "SponsorTier"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SponsorBenefitStatus" ADD CONSTRAINT "SponsorBenefitStatus_eventSponsorId_fkey" FOREIGN KEY ("eventSponsorId") REFERENCES "EventSponsor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SponsorBenefitStatus" ADD CONSTRAINT "SponsorBenefitStatus_benefitId_fkey" FOREIGN KEY ("benefitId") REFERENCES "SponsorBenefit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SponsorAddOn" ADD CONSTRAINT "SponsorAddOn_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventSponsorAddOn" ADD CONSTRAINT "EventSponsorAddOn_eventSponsorId_fkey" FOREIGN KEY ("eventSponsorId") REFERENCES "EventSponsor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventSponsorAddOn" ADD CONSTRAINT "EventSponsorAddOn_addOnId_fkey" FOREIGN KEY ("addOnId") REFERENCES "SponsorAddOn"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoothSpace" ADD CONSTRAINT "BoothSpace_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoothSpace" ADD CONSTRAINT "BoothSpace_eventSponsorId_fkey" FOREIGN KEY ("eventSponsorId") REFERENCES "EventSponsor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VirtualBooth" ADD CONSTRAINT "VirtualBooth_eventSponsorId_fkey" FOREIGN KEY ("eventSponsorId") REFERENCES "EventSponsor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VirtualBoothAsset" ADD CONSTRAINT "VirtualBoothAsset_boothId_fkey" FOREIGN KEY ("boothId") REFERENCES "VirtualBooth"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VirtualBoothOffer" ADD CONSTRAINT "VirtualBoothOffer_boothId_fkey" FOREIGN KEY ("boothId") REFERENCES "VirtualBooth"("id") ON DELETE CASCADE ON UPDATE CASCADE;

