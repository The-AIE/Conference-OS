-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "BroadcastRecipient_email_lower_c_idx" ON "BroadcastRecipient" (lower("email") COLLATE "C");
