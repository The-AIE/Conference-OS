-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "CeProgramRole_clerkUserId_idx" ON "CeProgramRole"("clerkUserId");
