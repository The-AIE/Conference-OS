-- DSAR #489 / #556: one concurrent index per migration; do not wrap in transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "CfpSubmission_clerkUserId_idx" ON "CfpSubmission"("clerkUserId");
