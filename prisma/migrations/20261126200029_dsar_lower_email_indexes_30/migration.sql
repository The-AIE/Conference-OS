-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SupportCase_fromEmail_lower_idx" ON "SupportCase" (lower("fromEmail"));
