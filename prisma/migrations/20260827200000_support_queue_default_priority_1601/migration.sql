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

-- Already-existing Sponsors queues (every event created before this
-- migration) are reconciled to the owner's "Sponsors defaultPriority = HIGH"
-- decision by the application, not by SQL here: ensureDefaultSupportQueues
-- (src/lib/support/queues.ts) fills a NULL defaultPriority on a default-slug
-- queue from DEFAULT_SUPPORT_QUEUES on every call, guarded by
-- `defaultPriority: null`, and it runs on every inbound email that resolves
-- an event as well as from the organizer "ensure default queues" action.
-- Keeping the data reconciliation out of migration SQL keeps this migration
-- additive-only per scripts/migration-lint.mjs (#1290).
