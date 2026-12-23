-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "EulaAcceptance_acceptedByEmail_lower_idx" ON "EulaAcceptance" (lower("acceptedByEmail"));
