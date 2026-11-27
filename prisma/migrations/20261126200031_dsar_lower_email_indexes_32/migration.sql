-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SupportChat_visitorEmail_lower_idx" ON "SupportChat" (lower("visitorEmail"));
