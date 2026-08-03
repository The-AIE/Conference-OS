-- #972 round 2 review (additive, lower priority): supporting indexes for
-- two hot read paths. Additive only; IF NOT EXISTS for re-run safety.

-- Inngest due-date reminder scan (project-task-reminders.ts) queries GLOBALLY
-- across events: completedAt IS NULL, dueAt <= horizon, ordered by dueAt asc.
CREATE INDEX IF NOT EXISTS "ProjectTask_completedAt_dueAt_idx"
  ON "ProjectTask"("completedAt", "dueAt");

-- Production Hub task activity (listTaskCollabAction) filters DomainEvent by
-- eventId, ordered by createdAt desc.
CREATE INDEX IF NOT EXISTS "DomainEvent_eventId_createdAt_idx"
  ON "DomainEvent"("eventId", "createdAt");
