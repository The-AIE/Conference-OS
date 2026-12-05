-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SupportCaseParticipant_email_lower_idx" ON "SupportCaseParticipant" (lower("email"));
