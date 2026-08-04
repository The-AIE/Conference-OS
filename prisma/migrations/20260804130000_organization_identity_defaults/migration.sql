-- #1049: org-level visual identity defaults.
--
-- Mirrors the five existing Event.theme* columns onto Organization so an event
-- that leaves its own theme field null inherits the organization's value. This
-- makes brand consistency the default across every event an organization runs,
-- and divergence something an organizer has to ask for. Resolution order lives
-- in src/lib/event-identity.ts; nothing reads these columns directly.
--
-- Purely additive — five NULLable columns on one existing table. No existing
-- table, column, type, or constraint is touched, so existing rows and any
-- currently-running code are unaffected: every column defaults to NULL, which
-- the resolver reads as "inherit", which is the pre-change behaviour.
--
-- Guarded (ADD COLUMN IF NOT EXISTS) to match house style for partially
-- reconciled migration histories.

ALTER TABLE "Organization"
  ADD COLUMN IF NOT EXISTS "themePrimaryColor" TEXT,
  ADD COLUMN IF NOT EXISTS "themeAccentColor" TEXT,
  ADD COLUMN IF NOT EXISTS "themeDarkBg" TEXT,
  ADD COLUMN IF NOT EXISTS "themeFont" TEXT,
  ADD COLUMN IF NOT EXISTS "themeButtonStyle" TEXT;
