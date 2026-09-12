-- #1983: parent brand site for the two-bar public header.
--
-- Purely additive: two NULLable columns on one existing table. NULL means
-- "no parent site", which renders today's single header, so existing rows
-- and currently-running code are unaffected.
--
-- Guarded (ADD COLUMN IF NOT EXISTS) to match house style for partially
-- reconciled migration histories.

ALTER TABLE "Organization"
  ADD COLUMN IF NOT EXISTS "parentSiteUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "parentSiteName" TEXT;
