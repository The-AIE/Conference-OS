-- #1642 item 1: EventPlan allowed duplicate (eventId, revision) pairs.
--
-- Every plan has historically been created with revision hardcoded to 1, so
-- any event with more than one plan holds duplicates TODAY. The unique index
-- therefore cannot land alone: existing rows are renumbered first, keeping
-- their createdAt order (id as a deterministic tiebreak) so relative plan
-- history is preserved. Rows already unique per event keep revision = 1.
--
-- Additive apart from the renumber: no column, type, or table changes.
--
-- Explicit transaction + table lock (round-2 review finding): the renumber
-- and the index creation are two separate statements. Without an explicit
-- wrap, a crash/cancel between them -- or a concurrent EventPlan insert
-- landing in the gap -- leaves prod with committed renumbers and no
-- uniqueness guarantee, or a duplicate slipping in before the index locks
-- writers out. SHARE ROW EXCLUSIVE blocks concurrent INSERT/UPDATE/DELETE
-- on EventPlan for the (brief) duration of this migration while still
-- allowing reads.

BEGIN;

LOCK TABLE "EventPlan" IN SHARE ROW EXCLUSIVE MODE;

-- Renumber existing plans per event so (eventId, revision) is unique before
-- the constraint lands.
WITH numbered AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY "eventId"
      ORDER BY "createdAt" ASC, id ASC
    ) AS rn
  FROM "EventPlan"
)
UPDATE "EventPlan" p
SET "revision" = numbered.rn
FROM numbered
WHERE p.id = numbered.id
  AND p."revision" <> numbered.rn;

-- CreateIndex
CREATE UNIQUE INDEX "EventPlan_eventId_revision_key" ON "EventPlan"("eventId", "revision");

COMMIT;
