-- #1601 owner decision (2026-08-27): auto-priority-by-queue rule.
--
-- SupportQueue.defaultPriority sets the INITIAL SupportCase.priority for a
-- new case landing in that queue, evaluated at case creation alongside the
-- existing routing rules (see src/lib/support/queues.ts:getNewCasePriorityForQueue).
-- NULL falls back to 'NORMAL' at read time — never at the DB level, so a
-- future default change here never rewrites already-created cases.
-- Priority stays mutable per case afterward; this column never locks it.
--
-- Purely additive — one new nullable column referencing the existing
-- SupportCasePriority enum (already created in
-- 20260728040000_support_inbound_cases). No existing table, column, type,
-- or constraint is touched.
ALTER TABLE "SupportQueue"
  ADD COLUMN IF NOT EXISTS "defaultPriority" "SupportCasePriority";

-- Backfill (#1601 owner decision): "Sponsors queue's defaultPriority = HIGH"
-- applies to every Sponsors queue that already exists (all events created
-- before this migration), not only queues provisioned after it. Without this
-- backfill the owner's decision would silently apply only to brand-new
-- events, leaving every already-running event's Sponsors queue on the old
-- (implicit NORMAL) behavior. Guarded by "defaultPriority IS NULL" so a
-- re-run (or a hand-set override already in place) is a no-op.
UPDATE "SupportQueue"
  SET "defaultPriority" = 'HIGH'
  WHERE "slug" = 'sponsors' AND "defaultPriority" IS NULL;
