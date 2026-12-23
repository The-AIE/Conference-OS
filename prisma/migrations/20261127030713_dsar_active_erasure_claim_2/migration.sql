-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "DataSubjectRequest_activeErasureKey_key" ON "DataSubjectRequest"("activeErasureKey");
