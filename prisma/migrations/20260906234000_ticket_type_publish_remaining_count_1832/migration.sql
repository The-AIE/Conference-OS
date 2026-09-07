-- #1832: explicit, default-off opt-in for publishing live remaining seats.
-- Additive only; no existing tier is opted in by this migration.
ALTER TABLE "TicketType"
ADD COLUMN "publishRemainingCount" BOOLEAN NOT NULL DEFAULT false;
