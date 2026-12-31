-- #886 follow-up. A legacy name path can run to 399 characters, but
-- "legacySlug" stops at 80. Longer paths are stored verbatim here with a
-- fixed-size lookup key, so the text never has to fit a B-tree entry.
-- Additive only: no backfill and no change to an existing column or check.

-- AlterTable
ALTER TABLE "PartnerPage" ADD COLUMN "legacyLongSlug" TEXT;
ALTER TABLE "PartnerPage" ADD COLUMN "legacyLongSlugKey" BYTEA;

-- CreateIndex
CREATE UNIQUE INDEX "PartnerPage_eventId_legacyLongSlugKey_key" ON "PartnerPage"("eventId", "legacyLongSlugKey");

-- A record has a short legacy path, a long one, or neither. The key is always
-- the SHA-256 of the stored text, so a lookup by key cannot name other text.
ALTER TABLE "PartnerPage" ADD CONSTRAINT "PartnerPage_long_alias" CHECK (
    ("legacyLongSlug" IS NULL AND "legacyLongSlugKey" IS NULL)
    OR (
        "legacySlug" IS NULL
        AND "legacyLongSlug" IS NOT NULL
        AND "legacyLongSlugKey" IS NOT NULL
        AND char_length("legacyLongSlug") > 80
        AND "legacyLongSlug" COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
        AND "legacyLongSlug" COLLATE "C" !~ '^c[a-z0-9]{20,}$'
        AND "legacyLongSlugKey" = sha256(convert_to("legacyLongSlug", 'UTF8'))
    )
);
