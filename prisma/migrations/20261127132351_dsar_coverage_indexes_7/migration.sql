-- One concurrent index per migration; do not wrap in a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "BroadcastRecipient_phone_international_idx" ON "BroadcastRecipient" (regexp_replace(regexp_replace("phone", '[^0-9]', '', 'g'), '^00', '', ''));
