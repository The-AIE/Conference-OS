-- #116: public vs private events with optional access password.
-- Nullable + default PUBLIC so existing rows keep today's listed behavior.
-- Additive only (schema-diff-guard safe).

CREATE TYPE "EventVisibility" AS ENUM ('PUBLIC', 'PRIVATE');

ALTER TABLE "Event" ADD COLUMN "visibility" "EventVisibility" DEFAULT 'PUBLIC';
ALTER TABLE "Event" ADD COLUMN "accessPasswordHash" TEXT;
