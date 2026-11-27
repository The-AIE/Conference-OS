-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ScholarshipApplication_email_lower_idx" ON "ScholarshipApplication" (lower("email"));
