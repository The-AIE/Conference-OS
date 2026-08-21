-- #973: persist the event start a Playbook project was last generated or
-- re-anchored against, and mark Playbook-generated task/milestone rows so
-- drift is "the event date moved on provenance-tagged work" — not a
-- template revision, and not a manually-added row that happens to share a
-- title. Additive only: nullable timestamp, booleans with server default.

ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "playbookAppliedAnchorAt" TIMESTAMP(3);

ALTER TABLE "ProjectTask" ADD COLUMN IF NOT EXISTS "playbookGenerated" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "ProjectMilestone" ADD COLUMN IF NOT EXISTS "playbookGenerated" BOOLEAN NOT NULL DEFAULT false;
