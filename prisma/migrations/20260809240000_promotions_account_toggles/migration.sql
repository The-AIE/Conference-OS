-- #1219: per-channel on/off toggles for paid ad accounts on the deployment-wide
-- SiteIntegrationSettings singleton. Additive only: three nullable-default
-- booleans. Defaults true so existing deployments that already have a settings
-- row (or get one via ESP seed) keep offering connected accounts until an
-- organizer turns a channel off. Env vars remain the credential/account-id
-- fallback when no row exists yet (app-layer dual-read).

-- AlterTable
ALTER TABLE "SiteIntegrationSettings" ADD COLUMN "metaAdsEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "SiteIntegrationSettings" ADD COLUMN "linkedInAdsEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "SiteIntegrationSettings" ADD COLUMN "googleAdsEnabled" BOOLEAN NOT NULL DEFAULT true;
