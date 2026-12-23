-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "CommPreference_phone_digits_idx" ON "CommPreference" (regexp_replace("phone", '[^0-9]', '', 'g'));
