-- #1824 #1825 #1826 #1828 #1837 — the data the configurable homepage reads.
-- Batched into one migration deliberately: prisma/schema.prisma is a
-- one-claimant-at-a-time hot file, so five separate schema PRs would serialize
-- five rehearsals and five reviews for eighty lines of additions.
--
-- Additive only. No existing column, type, or constraint is renamed, dropped,
-- or reformatted. EventTestimonial is EXTENDED rather than replaced — a second
-- testimonial model would have split one concept across two tables.

-- CreateEnum
CREATE TYPE "DatePrecision" AS ENUM ('DAY', 'MONTH');

-- AlterTable: #1837 vector brand mark, for the places a raster cannot go
ALTER TABLE "Organization" ADD COLUMN "markSvgUrl" TEXT;

-- AlterTable: #1826 public presentation for tracks, distinct from operational copy
ALTER TABLE "Track" ADD COLUMN "icon" TEXT;
ALTER TABLE "Track" ADD COLUMN "orderIndex" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Track" ADD COLUMN "marketingDescription" TEXT;

-- AlterTable: #1828 consent and captions. consentedAt stays nullable so no
-- existing row is retroactively claimed to have consent it never recorded.
-- The consuming public read path must filter on IS NOT NULL before rendering
-- testimonial media; that consumer change is outside this data-only migration.
ALTER TABLE "EventTestimonial" ADD COLUMN "consentedAt" TIMESTAMP(3);
ALTER TABLE "EventTestimonial" ADD COLUMN "captionsUrl" TEXT;
ALTER TABLE "EventTestimonial" ADD COLUMN "mediaPosterUrl" TEXT;
ALTER TABLE "EventTestimonial" ADD COLUMN "orderIndex" INTEGER NOT NULL DEFAULT 0;

-- CreateTable: #1824 the announcement arc
CREATE TABLE "CampaignPhase" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "ctaText" TEXT,
    "ctaHref" TEXT,
    "altText" TEXT,
    "altHref" TEXT,
    "showKeys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hideKeys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignPhase_pkey" PRIMARY KEY ("id")
);

-- CreateTable: #1825 one row per day, month-only allowed
CREATE TABLE "EventDay" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "location" TEXT,
    "date" TIMESTAMP(3) NOT NULL,
    "precision" "DatePrecision" NOT NULL DEFAULT 'DAY',
    "orderIndex" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventDay_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CampaignPhase_eventId_key_key" ON "CampaignPhase"("eventId", "key");

-- CreateIndex
CREATE INDEX "CampaignPhase_eventId_startsAt_idx" ON "CampaignPhase"("eventId", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "EventDay_eventId_key_key" ON "EventDay"("eventId", "key");

-- CreateIndex
CREATE INDEX "EventDay_eventId_orderIndex_idx" ON "EventDay"("eventId", "orderIndex");

-- AddForeignKey
ALTER TABLE "CampaignPhase" ADD CONSTRAINT "CampaignPhase_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventDay" ADD CONSTRAINT "EventDay_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
