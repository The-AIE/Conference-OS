-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "agentGreeting" TEXT,
ADD COLUMN     "customHeadScripts" TEXT,
ADD COLUMN     "gaMeasurementId" TEXT,
ADD COLUMN     "linkedinPartnerId" TEXT,
ADD COLUMN     "logoUrl" TEXT,
ADD COLUMN     "metaPixelId" TEXT,
ADD COLUMN     "supportEmail" TEXT,
ADD COLUMN     "termsOfService" TEXT,
ADD COLUMN     "themeAccentColor" TEXT,
ADD COLUMN     "themeButtonStyle" TEXT,
ADD COLUMN     "themeDarkBg" TEXT,
ADD COLUMN     "themeFont" TEXT,
ADD COLUMN     "themePrimaryColor" TEXT,
ADD COLUMN     "timezone" TEXT NOT NULL DEFAULT 'America/New_York';

-- CreateTable
CREATE TABLE "PageView" (
    "id" TEXT NOT NULL,
    "eventId" TEXT,
    "path" TEXT NOT NULL,
    "referrer" TEXT,
    "referrerHost" TEXT,
    "visitorId" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PageView_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PageView_eventId_createdAt_idx" ON "PageView"("eventId", "createdAt");

-- CreateIndex
CREATE INDEX "PageView_path_idx" ON "PageView"("path");

-- CreateIndex
CREATE INDEX "PageView_referrerHost_idx" ON "PageView"("referrerHost");

-- AddForeignKey
ALTER TABLE "PageView" ADD CONSTRAINT "PageView_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
