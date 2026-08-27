-- Additive enum values for #1028: per-trigger gating of Production Hub task
-- chat delivery. Lets an event's Slack/Discord integration declare it wants
-- production-task assignment/blocked notifications, scoped exactly like every
-- other trigger (ANNOUNCEMENT, NEW_REGISTRATION, CFP_SUBMISSION,
-- TICKET_MILESTONE). Additive only: `triggers` defaults to `[]`, so no existing
-- integration begins receiving task events until an operator opts in. Old code
-- ignores the new value; no backfill.

ALTER TYPE "SlackTrigger" ADD VALUE IF NOT EXISTS 'PRODUCTION_TASK';
ALTER TYPE "DiscordTrigger" ADD VALUE IF NOT EXISTS 'PRODUCTION_TASK';
