-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Sponsor_contactPhone_digits_idx" ON "Sponsor" (regexp_replace("contactPhone", '[^0-9]', '', 'g'));
