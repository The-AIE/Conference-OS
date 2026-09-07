-- #1848: organizer-authored, optional one-line speaker card copy.
-- Additive only: no default or backfill, so existing sessions remain absent.

-- AlterTable
ALTER TABLE "Session" ADD COLUMN "speakerBlurb" TEXT;
