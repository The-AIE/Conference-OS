-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Invitee_email_lower_idx" ON "Invitee" (lower("email"));
