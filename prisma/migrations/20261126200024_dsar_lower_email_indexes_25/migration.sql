-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SessionSignup_email_lower_idx" ON "SessionSignup" (lower("email"));
