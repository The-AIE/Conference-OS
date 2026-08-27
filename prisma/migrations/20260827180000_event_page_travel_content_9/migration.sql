-- #9: per-event Travel page — hotel blocks (rate/deadline/booking link) +
-- transit info, stored as JSON on EventPageConfig. Parking is intentionally
-- NOT duplicated here: the Travel page reuses Venue.parkingInfo. Additive
-- only: nullable JSON column, no backfill required.

ALTER TABLE "EventPageConfig" ADD COLUMN IF NOT EXISTS "travelContent" JSONB;
