-- Additive snapshot of the signed-in attendee's OAuth avatar for event
-- surfaces that cannot resolve a live Clerk session.
ALTER TABLE "Registration" ADD COLUMN "avatarUrl" TEXT;
