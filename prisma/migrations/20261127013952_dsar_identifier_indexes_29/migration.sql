-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "VolunteerProfile_emailNormalized_lower_c_idx" ON "VolunteerProfile" (lower("emailNormalized") COLLATE "C");
