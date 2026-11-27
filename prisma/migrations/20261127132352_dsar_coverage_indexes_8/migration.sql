-- One concurrent index per migration; do not wrap in a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "CommPreference_phone_international_idx" ON "CommPreference" (regexp_replace(regexp_replace("phone", '[^0-9]', '', 'g'), '^00', '', ''));
