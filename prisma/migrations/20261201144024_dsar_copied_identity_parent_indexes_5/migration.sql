-- DSAR #489 / #556: one concurrent index per migration; do not wrap in transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Registration_clerkUserId_idx" ON "Registration"("clerkUserId");
