-- #2001: link imported speaker records and speaker applicants to the person's account.
-- Additive only: nullable columns and plain indexes. Every existing row stays unlinked.
ALTER TABLE "Session" ADD COLUMN "speakerClerkUserId" TEXT;
ALTER TABLE "SessionSpeaker" ADD COLUMN "clerkUserId" TEXT;
ALTER TABLE "SpeakerApplicant" ADD COLUMN "clerkUserId" TEXT;

CREATE INDEX "Session_speakerClerkUserId_idx" ON "Session"("speakerClerkUserId");
CREATE INDEX "SessionSpeaker_clerkUserId_idx" ON "SessionSpeaker"("clerkUserId");
CREATE INDEX "SpeakerApplicant_clerkUserId_idx" ON "SpeakerApplicant"("clerkUserId");
