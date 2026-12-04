-- One concurrent index per migration; do not wrap in a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SessionSignup_clerkUserId_idx" ON "SessionSignup"("clerkUserId");
