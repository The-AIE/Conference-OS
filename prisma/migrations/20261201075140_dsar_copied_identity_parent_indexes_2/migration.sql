-- DSAR #489 / #556: one concurrent index per migration; do not wrap in a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "EulaAcceptance_acceptedByClerkId_idx" ON "EulaAcceptance"("acceptedByClerkId");
