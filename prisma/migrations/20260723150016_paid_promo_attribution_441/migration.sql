-- CreateTable
CREATE TABLE "PromoChannelPerformance" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "metricDate" DATE NOT NULL,
    "utmSource" TEXT NOT NULL,
    "utmMedium" TEXT NOT NULL DEFAULT 'paid',
    "utmCampaign" TEXT NOT NULL,
    "externalCampaignId" TEXT NOT NULL DEFAULT '',
    "spendCents" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "provider" TEXT NOT NULL DEFAULT 'manual',
    "lastSyncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PromoChannelPerformance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PromoChannelPerformance_eventId_idx" ON "PromoChannelPerformance"("eventId");

-- CreateIndex
CREATE INDEX "PromoChannelPerformance_eventId_channel_idx" ON "PromoChannelPerformance"("eventId", "channel");

-- CreateIndex
CREATE INDEX "PromoChannelPerformance_eventId_metricDate_idx" ON "PromoChannelPerformance"("eventId", "metricDate");

-- CreateIndex
CREATE INDEX "PromoChannelPerformance_eventId_utmSource_utmMedium_utmCamp_idx" ON "PromoChannelPerformance"("eventId", "utmSource", "utmMedium", "utmCampaign");

-- CreateIndex
CREATE UNIQUE INDEX "PromoChannelPerformance_eventId_channel_metricDate_utmSourc_key" ON "PromoChannelPerformance"("eventId", "channel", "metricDate", "utmSource", "utmMedium", "utmCampaign", "externalCampaignId");

-- AddForeignKey
ALTER TABLE "PromoChannelPerformance" ADD CONSTRAINT "PromoChannelPerformance_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
