-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "DataSubjectRequest_subjectEmail_lower_idx" ON "DataSubjectRequest" (lower("subjectEmail"));
