-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "TicketOrder_billingEmail_lower_idx" ON "TicketOrder" (lower("billingEmail"));
