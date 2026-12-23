-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SpeakerApplicant_emailNorm_lower_c_idx" ON "SpeakerApplicant" (lower("emailNorm") COLLATE "C");
