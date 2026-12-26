-- CreateEnum
CREATE TYPE "PartnerPageStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "PartnerPage" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventSponsorId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "legacySlug" TEXT,
    "status" "PartnerPageStatus" NOT NULL DEFAULT 'DRAFT',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "draft" JSONB NOT NULL DEFAULT '{}',
    "published" JSONB,
    "publishedRevision" INTEGER,
    "publishedAt" TIMESTAMP(3),
    "publishedBy" TEXT,
    "withdrawnAt" TIMESTAMP(3),
    "withdrawnBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    -- Lowercase ASCII words joined by single hyphens, compared bytewise so the
    -- database locale cannot widen the ranges. A segment shaped like a record
    -- ID is refused because the public resolver reads that shape as an ID.
    CONSTRAINT "PartnerPage_slug_format" CHECK (
        char_length("slug") BETWEEN 1 AND 80
        AND "slug" COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
        AND "slug" COLLATE "C" !~ '^c[a-z0-9]{20,}$'
    ),
    CONSTRAINT "PartnerPage_legacy_slug_format" CHECK (
        "legacySlug" IS NULL
        OR (
            char_length("legacySlug") BETWEEN 1 AND 80
            AND "legacySlug" COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
            AND "legacySlug" COLLATE "C" !~ '^c[a-z0-9]{20,}$'
        )
    ),
    CONSTRAINT "PartnerPage_revision" CHECK (
        "revision" >= 1
        AND ("publishedRevision" IS NULL OR "publishedRevision" BETWEEN 1 AND "revision")
    ),
    CONSTRAINT "PartnerPage_content_shape" CHECK (
        jsonb_typeof("draft") = 'object'
        AND ("published" IS NULL OR jsonb_typeof("published") = 'object')
    ),
    -- DRAFT has never been public. PUBLISHED always carries a full snapshot.
    -- WITHDRAWN keeps or drops the whole snapshot and is always timestamped.
    CONSTRAINT "PartnerPage_publication" CHECK (
        ("published" IS NULL) = ("publishedRevision" IS NULL)
        AND ("published" IS NULL) = ("publishedAt" IS NULL)
        AND ("status" = 'WITHDRAWN') = ("withdrawnAt" IS NOT NULL)
        AND ("status" <> 'DRAFT' OR "published" IS NULL)
        AND ("status" <> 'PUBLISHED' OR "published" IS NOT NULL)
    ),
    CONSTRAINT "PartnerPage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PartnerPage_eventSponsorId_key" ON "PartnerPage"("eventSponsorId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerPage_eventSponsorId_eventId_key" ON "PartnerPage"("eventSponsorId", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerPage_eventId_slug_key" ON "PartnerPage"("eventId", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerPage_eventId_legacySlug_key" ON "PartnerPage"("eventId", "legacySlug");

-- AddForeignKey
ALTER TABLE "PartnerPage" ADD CONSTRAINT "PartnerPage_eventSponsorId_eventId_fkey" FOREIGN KEY ("eventSponsorId", "eventId") REFERENCES "EventSponsor"("id", "eventId") ON DELETE CASCADE ON UPDATE RESTRICT;
