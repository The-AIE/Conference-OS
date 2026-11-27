-- One concurrent index per migration; do not wrap in a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "CrmContact_phone_international_idx" ON "CrmContact" (regexp_replace(regexp_replace("phone", '[^0-9]', '', 'g'), '^00', '', ''));
