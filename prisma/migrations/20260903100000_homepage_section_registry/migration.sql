-- #1823 Homepage section registry: the public homepage becomes a set of typed,
-- orderable, individually hideable rows instead of a sequence fixed in
-- src/app/(public)/page.tsx. Additive only — no existing column, type, or
-- constraint is renamed, dropped, or reformatted.

-- CreateEnum
CREATE TYPE "HomepageSectionType" AS ENUM ('HERO', 'AUDIENCE_BAND', 'PHOTO_COLLAGE', 'TESTIMONIALS', 'SPEAKERS', 'MANIFESTO', 'PLACE', 'COMMITMENT', 'TRACKS', 'PROGRAMME_DAYS', 'TICKETS', 'SPONSORSHIP', 'EVENTS_DIRECTORY', 'SIZZLE_REEL', 'NEWSLETTER', 'CONTACT', 'SCROLL_SET_PIECE');

-- CreateTable
CREATE TABLE "HomepageSection" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "type" "HomepageSectionType" NOT NULL,
    "orderIndex" INTEGER NOT NULL DEFAULT 0,
    "isVisible" BOOLEAN NOT NULL DEFAULT true,
    "config" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HomepageSection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HomepageSection_organizationId_key_key" ON "HomepageSection"("organizationId", "key");

-- CreateIndex
CREATE INDEX "HomepageSection_organizationId_orderIndex_idx" ON "HomepageSection"("organizationId", "orderIndex");

-- AddForeignKey
ALTER TABLE "HomepageSection" ADD CONSTRAINT "HomepageSection_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
