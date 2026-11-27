-- Indexed candidates for nested legacy receipt email tokens; exact matches are rechecked.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "DomainEvent_dsar_receipt_tokens_idx" ON "DomainEvent" USING GIN (regexp_split_to_array(lower("payload"::text || ' ' || coalesce("eventId", '')), '[^[:alnum:]]+'));
