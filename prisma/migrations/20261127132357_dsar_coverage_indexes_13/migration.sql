-- One concurrent index per migration; do not wrap in a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "VolunteerProfile_phone_international_idx" ON "VolunteerProfile" (regexp_replace(regexp_replace("phone", '[^0-9]', '', 'g'), '^00', '', ''));
