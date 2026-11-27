-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Vendor_contactEmail_lower_c_idx" ON "Vendor" (lower("contactEmail") COLLATE "C");
