-- Additive only. Two new tables, one new enum, and one new nullable column on
-- an existing table. Nothing is renamed, dropped, or reordered, and every
-- existing row keeps its current meaning.
--
-- Why these exist:
--   Organization  — site-wide branding lived as string literals in
--                   src/app/page.tsx, which meant the codebase served exactly
--                   one conference. This is the seam that makes it data.
--   Post          — news and blog served from this site instead of linking
--                   out to a third-party newsletter host.
--
-- The Event side of the featured-event relation is a nullable, uniquely
-- indexed FK on Organization, so no column is added to Event at all and the
-- Event table is untouched by this migration.

CREATE TYPE "PostStatus" AS ENUM ('DRAFT', 'PUBLISHED');

CREATE TABLE "Organization" (
    "id"              TEXT NOT NULL,
    "name"            TEXT NOT NULL,
    "tagline"         TEXT,
    "logoUrl"         TEXT,
    "faviconUrl"      TEXT,
    "location"        TEXT,
    "blurb"           TEXT,
    "featuredEventId" TEXT,
    "heroHeadline"    TEXT,
    "heroSubhead"     TEXT,
    "sizzleVideoUrl"  TEXT,
    "sizzlePosterUrl" TEXT,
    "contactEmail"    TEXT,
    "newsletterUrl"   TEXT,
    "linkedinUrl"     TEXT,
    "youtubeUrl"      TEXT,
    "xUrl"            TEXT,
    "instagramUrl"    TEXT,
    "facebookUrl"     TEXT,
    "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"       TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Organization_featuredEventId_key" ON "Organization"("featuredEventId");

-- SET NULL, not CASCADE: deleting an event must never delete the site's
-- identity record. The homepage falls back to "no featured event" instead.
ALTER TABLE "Organization"
  ADD CONSTRAINT "Organization_featuredEventId_fkey"
  FOREIGN KEY ("featuredEventId") REFERENCES "Event"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "Post" (
    "id"            TEXT NOT NULL,
    "slug"          TEXT NOT NULL,
    "title"         TEXT NOT NULL,
    "excerpt"       TEXT,
    "body"          TEXT NOT NULL,
    "category"      TEXT,
    "authorName"    TEXT,
    "coverImageUrl" TEXT,
    "status"        "PostStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt"   TIMESTAMP(3),
    "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"     TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Post_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Post_slug_key" ON "Post"("slug");
CREATE INDEX "Post_status_publishedAt_idx" ON "Post"("status", "publishedAt");
