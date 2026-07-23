-- CreateTable
CREATE TABLE "LinkedInMarketingConnection" (
    "id" TEXT NOT NULL,
    "adAccountId" TEXT,
    "organizationUrn" TEXT,
    "accessToken" TEXT NOT NULL DEFAULT '',
    "refreshToken" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "scopes" TEXT,
    "connectedByClerkId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DISCONNECTED',
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LinkedInMarketingConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LinkedInAdCampaign" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "assetSetId" TEXT,
    "linkedInCampaignId" TEXT NOT NULL,
    "linkedInCampaignGroupId" TEXT,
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

    CONSTRAINT "LinkedInAdCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LinkedInAdCampaign_eventId_idx" ON "LinkedInAdCampaign"("eventId");

-- CreateIndex
CREATE INDEX "LinkedInAdCampaign_eventId_createdAt_idx" ON "LinkedInAdCampaign"("eventId", "createdAt");

-- CreateIndex
CREATE INDEX "LinkedInAdCampaign_linkedInCampaignId_idx" ON "LinkedInAdCampaign"("linkedInCampaignId");

-- CreateIndex
CREATE INDEX "LinkedInAdCampaign_assetSetId_idx" ON "LinkedInAdCampaign"("assetSetId");

-- AddForeignKey
ALTER TABLE "LinkedInAdCampaign" ADD CONSTRAINT "LinkedInAdCampaign_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LinkedInAdCampaign" ADD CONSTRAINT "LinkedInAdCampaign_assetSetId_fkey" FOREIGN KEY ("assetSetId") REFERENCES "AdAssetSet"("id") ON DELETE SET NULL ON UPDATE CASCADE;
