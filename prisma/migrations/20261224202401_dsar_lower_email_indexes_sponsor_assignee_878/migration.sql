-- #878. Concurrent expression indexes must run alone, outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SponsorCompTicket_assigneeEmail_lower_idx" ON "SponsorCompTicket" (lower("assigneeEmail"));
