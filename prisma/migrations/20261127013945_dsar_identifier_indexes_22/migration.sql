-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "CommPreference_email_lower_c_idx" ON "CommPreference" (lower("email") COLLATE "C");
