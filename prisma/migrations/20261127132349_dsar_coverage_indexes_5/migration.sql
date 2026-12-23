-- One concurrent index per migration; do not wrap in a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SessionReview_clerkUserId_idx" ON "SessionReview"("clerkUserId");
