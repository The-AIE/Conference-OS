-- #832: organizer-configurable public navigation (site header/footer + per-event
-- header overrides). Purely additive — new enums, one new table, two new FKs,
-- three new indexes (the original composite, plus standalone eventId/parentId
-- indexes added after cross-vendor review). No existing table or column is touched.
--
-- Guarded (CREATE ... IF NOT EXISTS / duplicate_object catch) rather than the raw
-- `prisma migrate diff` output, matching this repo's house style for schema
-- changes given prod's `_prisma_migrations` table has never been fully
-- reconciled against prisma/migrations/ (see docs referenced from cos-schema) —
-- a guarded migration no-ops cleanly if any piece already exists instead of
-- failing "already exists" on a partially-applied environment.

DO $$ BEGIN
  CREATE TYPE "NavScope" AS ENUM ('SITE', 'EVENT');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "NavPlacement" AS ENUM ('HEADER', 'FOOTER_LEGAL', 'FOOTER_EVENTS');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

CREATE TABLE IF NOT EXISTS "NavItem" (
    "id" TEXT NOT NULL,
    "scope" "NavScope" NOT NULL,
    "placement" "NavPlacement" NOT NULL DEFAULT 'HEADER',
    "eventId" TEXT,
    "parentId" TEXT,
    "label" TEXT NOT NULL,
    "href" TEXT NOT NULL,
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "external" BOOLEAN NOT NULL DEFAULT false,
    "order" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NavItem_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "NavItem_scope_placement_eventId_parentId_order_idx"
  ON "NavItem"("scope", "placement", "eventId", "parentId", "order");

-- Standalone indexes: the composite above can't efficiently serve a
-- parentId-only depth/cycle check or the FK's own cascade-delete lookups.
CREATE INDEX IF NOT EXISTS "NavItem_eventId_idx" ON "NavItem"("eventId");
CREATE INDEX IF NOT EXISTS "NavItem_parentId_idx" ON "NavItem"("parentId");

DO $$ BEGIN
  ALTER TABLE "NavItem" ADD CONSTRAINT "NavItem_eventId_fkey"
    FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "NavItem" ADD CONSTRAINT "NavItem_parentId_fkey"
    FOREIGN KEY ("parentId") REFERENCES "NavItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
