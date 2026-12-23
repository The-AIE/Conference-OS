-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "GroupOrder_purchaserEmail_lower_idx" ON "GroupOrder" (lower("purchaserEmail"));
