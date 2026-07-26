-- Additive only: two new EventType values so meetups and webinars are
-- first-class event types instead of being faked as CONFERENCE.
--
-- Nothing is renamed, dropped, or reordered, and no existing row changes:
-- every current Event keeps the value it already has. Postgres 12+ allows
-- ALTER TYPE ... ADD VALUE inside a transaction as long as the new value is
-- not *used* in the same transaction — this migration only declares them.
--
-- IF NOT EXISTS keeps the migration safe to re-run against a database where
-- the values were already applied out of band (prod's _prisma_migrations
-- history is not yet reconciled with this folder — see docs/RELEASING.md).

ALTER TYPE "EventType" ADD VALUE IF NOT EXISTS 'MEETUP';
ALTER TYPE "EventType" ADD VALUE IF NOT EXISTS 'WEBINAR';
