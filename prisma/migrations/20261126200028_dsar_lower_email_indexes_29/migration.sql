-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SponsorCompTicket_claimedByEmail_lower_idx" ON "SponsorCompTicket" (lower("claimedByEmail"));
