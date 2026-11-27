-- One concurrent index per migration; do not wrap in a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Sponsor_contactPhone_international_idx" ON "Sponsor" (regexp_replace(regexp_replace("contactPhone", '[^0-9]', '', 'g'), '^00', '', ''));
