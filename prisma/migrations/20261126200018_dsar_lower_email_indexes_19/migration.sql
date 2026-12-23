-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "NewsletterSubscriber_email_lower_idx" ON "NewsletterSubscriber" (lower("email"));
