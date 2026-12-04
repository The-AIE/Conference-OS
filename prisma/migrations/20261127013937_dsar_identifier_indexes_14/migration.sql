-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ScholarshipApplication_phone_digits_idx" ON "ScholarshipApplication" (regexp_replace("phone", '[^0-9]', '', 'g'));
