-- One concurrent index per migration; do not wrap in a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "VolunteerSignup_phone_international_idx" ON "VolunteerSignup" (regexp_replace(regexp_replace("phone", '[^0-9]', '', 'g'), '^00', '', ''));
