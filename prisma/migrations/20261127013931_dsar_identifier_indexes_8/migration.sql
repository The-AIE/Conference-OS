-- DSAR #409: one statement per migration; concurrent indexes must run outside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "VolunteerSignup_phone_digits_idx" ON "VolunteerSignup" (regexp_replace("phone", '[^0-9]', '', 'g'));
