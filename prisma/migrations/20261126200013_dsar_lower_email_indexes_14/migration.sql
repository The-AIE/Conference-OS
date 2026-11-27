-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "GroupSeat_inviteEmail_lower_idx" ON "GroupSeat" (lower("inviteEmail"));
