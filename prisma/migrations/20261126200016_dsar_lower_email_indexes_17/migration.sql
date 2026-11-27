-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MediaPartnerApplication_contactEmail_lower_idx" ON "MediaPartnerApplication" (lower("contactEmail"));
