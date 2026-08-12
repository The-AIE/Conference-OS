-- #917: per-event sizzle reel fields for the public landing page builder.
-- Additive only. Mirrors Organization.sizzleVideoUrl / sizzlePosterUrl.
-- Guarded (ADD COLUMN IF NOT EXISTS) for partially reconciled histories.

ALTER TABLE "Event"
  ADD COLUMN IF NOT EXISTS "sizzleVideoUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "sizzlePosterUrl" TEXT;
