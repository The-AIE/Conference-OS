-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Lead_email_lower_idx" ON "Lead" (lower("email"));
