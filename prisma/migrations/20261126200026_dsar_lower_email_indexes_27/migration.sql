-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SpeakerComm_recipientEmail_lower_idx" ON "SpeakerComm" (lower("recipientEmail"));
