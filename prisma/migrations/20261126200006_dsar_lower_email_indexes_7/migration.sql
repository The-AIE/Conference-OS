-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "CfpSubmission_email_lower_idx" ON "CfpSubmission" (lower("email"));
