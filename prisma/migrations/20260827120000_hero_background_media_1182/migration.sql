-- #1182: configurable hero BACKGROUND media (image or video) for the sitewide
-- homepage (Organization) and individual event pages (EventPageConfig).
-- Additive only: every column is nullable with no default and no backfill, so
-- applying this migration cannot alter any existing row's behavior — an
-- unconfigured hero keeps rendering exactly as it does today.

-- Homepage hero background (distinct from the existing click-to-play sizzle reel).
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "heroBackgroundImageUrl" TEXT;
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "heroBackgroundVideoUrl" TEXT;
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "heroBackgroundPosterUrl" TEXT;

-- Per-event hero background video + poster, sibling to the existing heroImageUrl.
ALTER TABLE "EventPageConfig" ADD COLUMN IF NOT EXISTS "heroVideoUrl" TEXT;
ALTER TABLE "EventPageConfig" ADD COLUMN IF NOT EXISTS "heroPosterUrl" TEXT;
