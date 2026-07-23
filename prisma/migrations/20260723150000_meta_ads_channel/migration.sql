-- CreateTable
CREATE TABLE "MetaMarketingConnection" (
    "id" TEXT NOT NULL,
    "adAccountId" TEXT,
    "pageId" TEXT,
    "accessToken" TEXT NOT NULL DEFAULT '',
    "tokenExpiresAt" TIMESTAMP(3),
    "scopes" TEXT,
    "connectedByClerkId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DISCONNECTED',
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MetaMarketingConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MetaAdCampaign" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "assetSetId" TEXT,
    "metaCampaignId" TEXT NOT NULL,
    "metaAdSetId" TEXT,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "landingUrl" TEXT NOT NULL,
    "dailyBudgetAmount" TEXT,
    "currencyCode" TEXT NOT NULL DEFAULT 'USD',
    "creativeIdsJson" JSONB,
    "packageSnapshot" JSONB,
    "lastError" TEXT,
    "createdByClerkId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MetaAdCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MetaAdCampaign_eventId_idx" ON "MetaAdCampaign"("eventId");

-- CreateIndex
CREATE INDEX "MetaAdCampaign_eventId_createdAt_idx" ON "MetaAdCampaign"("eventId", "createdAt");

-- CreateIndex
CREATE INDEX "MetaAdCampaign_metaCampaignId_idx" ON "MetaAdCampaign"("metaCampaignId");

-- CreateIndex
CREATE INDEX "MetaAdCampaign_assetSetId_idx" ON "MetaAdCampaign"("assetSetId");

-- AddForeignKey
ALTER TABLE "MetaAdCampaign" ADD CONSTRAINT "MetaAdCampaign_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaAdCampaign" ADD CONSTRAINT "MetaAdCampaign_assetSetId_fkey" FOREIGN KEY ("assetSetId") REFERENCES "AdAssetSet"("id") ON DELETE SET NULL ON UPDATE CASCADE;
