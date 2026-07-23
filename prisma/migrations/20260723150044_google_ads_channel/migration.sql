-- CreateTable
CREATE TABLE "GoogleAdsConnection" (
    "id" TEXT NOT NULL,
    "customerId" TEXT,
    "loginCustomerId" TEXT,
    "accessToken" TEXT NOT NULL DEFAULT '',
    "refreshToken" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "scopes" TEXT,
    "connectedByClerkId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DISCONNECTED',
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleAdsConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleAdsCampaign" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "assetSetId" TEXT,
    "googleCampaignId" TEXT NOT NULL,
    "googleBudgetId" TEXT,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "landingUrl" TEXT NOT NULL,
    "dailyBudgetAmount" TEXT,
    "currencyCode" TEXT NOT NULL DEFAULT 'USD',
    "packageSnapshot" JSONB,
    "lastError" TEXT,
    "createdByClerkId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleAdsCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleAdsAdGroup" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "googleAdGroupId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PAUSED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleAdsAdGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleAdsAd" (
    "id" TEXT NOT NULL,
    "adGroupId" TEXT NOT NULL,
    "googleAdId" TEXT NOT NULL,
    "headline" TEXT NOT NULL,
    "landingUrl" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PAUSED',
    "variantIndex" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleAdsAd_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GoogleAdsCampaign_eventId_idx" ON "GoogleAdsCampaign"("eventId");

-- CreateIndex
CREATE INDEX "GoogleAdsCampaign_eventId_createdAt_idx" ON "GoogleAdsCampaign"("eventId", "createdAt");

-- CreateIndex
CREATE INDEX "GoogleAdsCampaign_googleCampaignId_idx" ON "GoogleAdsCampaign"("googleCampaignId");

-- CreateIndex
CREATE INDEX "GoogleAdsCampaign_assetSetId_idx" ON "GoogleAdsCampaign"("assetSetId");

-- CreateIndex
CREATE INDEX "GoogleAdsAdGroup_campaignId_idx" ON "GoogleAdsAdGroup"("campaignId");

-- CreateIndex
CREATE INDEX "GoogleAdsAdGroup_googleAdGroupId_idx" ON "GoogleAdsAdGroup"("googleAdGroupId");

-- CreateIndex
CREATE INDEX "GoogleAdsAd_adGroupId_idx" ON "GoogleAdsAd"("adGroupId");

-- CreateIndex
CREATE INDEX "GoogleAdsAd_googleAdId_idx" ON "GoogleAdsAd"("googleAdId");

-- AddForeignKey
ALTER TABLE "GoogleAdsCampaign" ADD CONSTRAINT "GoogleAdsCampaign_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleAdsCampaign" ADD CONSTRAINT "GoogleAdsCampaign_assetSetId_fkey" FOREIGN KEY ("assetSetId") REFERENCES "AdAssetSet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleAdsAdGroup" ADD CONSTRAINT "GoogleAdsAdGroup_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "GoogleAdsCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleAdsAd" ADD CONSTRAINT "GoogleAdsAd_adGroupId_fkey" FOREIGN KEY ("adGroupId") REFERENCES "GoogleAdsAdGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
