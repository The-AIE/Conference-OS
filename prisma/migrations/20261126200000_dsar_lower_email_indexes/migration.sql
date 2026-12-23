-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AffiliateOrganization_contactEmail_lower_idx" ON "AffiliateOrganization" (lower("contactEmail"));
