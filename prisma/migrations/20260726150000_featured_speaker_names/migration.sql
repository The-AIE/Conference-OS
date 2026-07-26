-- Additive: one nullable-by-default array column. Existing rows get an empty
-- array, which the homepage treats as "not curated" and falls back to showing
-- recent past speakers — so this changes no behaviour until an organizer
-- actually picks someone.
ALTER TABLE "Organization"
  ADD COLUMN "featuredSpeakerNames" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
