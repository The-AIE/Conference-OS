-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Sponsor_contactEmail_lower_c_idx" ON "Sponsor" (lower("contactEmail") COLLATE "C");
