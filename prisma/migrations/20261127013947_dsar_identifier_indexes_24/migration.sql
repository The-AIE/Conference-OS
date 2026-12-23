-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "PushSubscription_email_lower_c_idx" ON "PushSubscription" (lower("email") COLLATE "C");
