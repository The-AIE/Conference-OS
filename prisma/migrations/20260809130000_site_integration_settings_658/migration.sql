-- #658: deployment-wide integration settings, singleton like Organization
-- but a separate model so secrets here are never swept up by the broad
-- public-brand / Organization read paths. Additive only: adds one new
-- table, touches nothing existing. Event.espProvider/espListId/espEnabled
-- and Event.webinarApiKey are left in place for now (deprecated, not
-- dropped) until the app-layer backfill + read-path migration lands and is
-- verified in a follow-up PR -- dropping them here would not be additive.

-- CreateTable
CREATE TABLE "SiteIntegrationSettings" (
    "id" TEXT NOT NULL,
    "espProvider" "EspProvider",
    "espListId" TEXT,
    "espEnabled" BOOLEAN NOT NULL DEFAULT false,
    "webinarApiKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SiteIntegrationSettings_pkey" PRIMARY KEY ("id")
);
