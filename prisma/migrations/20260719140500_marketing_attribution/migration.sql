-- Add first- and last-touch registration attribution, an immutable Stripe paid
-- amount snapshot, and UTM context on the existing anonymous page-view
-- pipeline. Every column is nullable so this is safe for production rows that
-- predate attribution capture.
ALTER TABLE "Registration"
  ADD COLUMN "attributionVisitorId" TEXT,
  ADD COLUMN "firstTouchUtmSource" TEXT,
  ADD COLUMN "firstTouchUtmMedium" TEXT,
  ADD COLUMN "firstTouchUtmCampaign" TEXT,
  ADD COLUMN "firstTouchUtmContent" TEXT,
  ADD COLUMN "firstTouchUtmTerm" TEXT,
  ADD COLUMN "lastTouchUtmSource" TEXT,
  ADD COLUMN "lastTouchUtmMedium" TEXT,
  ADD COLUMN "lastTouchUtmCampaign" TEXT,
  ADD COLUMN "lastTouchUtmContent" TEXT,
  ADD COLUMN "lastTouchUtmTerm" TEXT,
  ADD COLUMN "paidAmountCents" INTEGER;

ALTER TABLE "PageView"
  ADD COLUMN "utmSource" TEXT,
  ADD COLUMN "utmMedium" TEXT,
  ADD COLUMN "utmCampaign" TEXT,
  ADD COLUMN "utmContent" TEXT,
  ADD COLUMN "utmTerm" TEXT;

CREATE INDEX "Registration_eventId_createdAt_idx"
  ON "Registration"("eventId", "createdAt");

CREATE INDEX "Registration_eventId_firstTouchUtmSource_createdAt_idx"
  ON "Registration"("eventId", "firstTouchUtmSource", "createdAt");

CREATE INDEX "PageView_eventId_utmSource_createdAt_idx"
  ON "PageView"("eventId", "utmSource", "createdAt");
