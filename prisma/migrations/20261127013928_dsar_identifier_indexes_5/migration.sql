-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "VolunteerSignup_clerkUserId_idx" ON "VolunteerSignup"("clerkUserId");
