-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MediaRegistration_email_lower_idx" ON "MediaRegistration" (lower("email"));
