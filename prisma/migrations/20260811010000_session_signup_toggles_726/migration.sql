-- #726: Session sign-up on/off — event-wide default + per-session override.
--
-- Event.sessionSignupsEnabled: default OFF so existing conferences do not
-- suddenly open seat reservation without an organizer decision.
-- Session.signupsEnabled: null inherits the event default; true/false force.
--
-- Purely additive — two new nullable columns. No existing table, column,
-- type, or constraint is touched.
--
-- Guarded (ADD COLUMN IF NOT EXISTS) to match house style for partially
-- reconciled migration histories.

ALTER TABLE "Event"
  ADD COLUMN IF NOT EXISTS "sessionSignupsEnabled" BOOLEAN DEFAULT false;

ALTER TABLE "Session"
  ADD COLUMN IF NOT EXISTS "signupsEnabled" BOOLEAN;
