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

-- Enforce the deployment-wide singleton at the database level. Without
-- this, two concurrent requests can both observe no row via findFirst and
-- both insert -- the app then holds two rows and every reader silently
-- picks the oldest one (lost admin writes, divergent ESP behavior).
-- Unique index on a constant expression is the standard Postgres pattern
-- for a single-row table; additive, does not touch existing data.
CREATE UNIQUE INDEX "SiteIntegrationSettings_singleton_idx"
    ON "SiteIntegrationSettings" ((TRUE));
