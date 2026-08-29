-- #979: CampaignLandingPage (many per event) plus click-ID columns on
-- PageView / Registration. Additive only: new enum + table + nullable
-- columns + indexes + FKs. No backfill. Existing PageView and Registration
-- rows keep NULL click-ID fields.

-- CreateEnum
CREATE TYPE "CampaignLandingPageStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateTable
CREATE TABLE "CampaignLandingPage" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "audienceLabel" TEXT NOT NULL,
    "status" "CampaignLandingPageStatus" NOT NULL DEFAULT 'DRAFT',
    "sections" JSONB NOT NULL,
    "utmCampaignDefault" TEXT,
    "adAssetSetId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignLandingPage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CampaignLandingPage_eventId_slug_key" ON "CampaignLandingPage"("eventId", "slug");

-- CreateIndex
CREATE INDEX "CampaignLandingPage_eventId_status_idx" ON "CampaignLandingPage"("eventId", "status");

-- AddForeignKey
ALTER TABLE "CampaignLandingPage" ADD CONSTRAINT "CampaignLandingPage_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignLandingPage" ADD CONSTRAINT "CampaignLandingPage_adAssetSetId_fkey" FOREIGN KEY ("adAssetSetId") REFERENCES "AdAssetSet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "PageView" ADD COLUMN "gclid" TEXT;
ALTER TABLE "PageView" ADD COLUMN "gbraid" TEXT;
ALTER TABLE "PageView" ADD COLUMN "wbraid" TEXT;
ALTER TABLE "PageView" ADD COLUMN "fbclid" TEXT;
ALTER TABLE "PageView" ADD COLUMN "msclkid" TEXT;
ALTER TABLE "PageView" ADD COLUMN "keyword" TEXT;

-- CreateIndex
CREATE INDEX "PageView_eventId_gclid_idx" ON "PageView"("eventId", "gclid");

-- AlterTable
ALTER TABLE "Registration" ADD COLUMN "firstTouchClickIds" JSONB;
ALTER TABLE "Registration" ADD COLUMN "lastTouchClickIds" JSONB;
