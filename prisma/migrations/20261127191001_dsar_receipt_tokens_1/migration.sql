-- Indexed candidates for nested legacy receipt email tokens; exact matches are rechecked.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AuditLog_dsar_receipt_tokens_idx" ON "AuditLog" USING GIN (regexp_split_to_array(lower(coalesce("diff"::text, '') || ' ' || "entityId" || ' ' || "entityType" || ' ' || coalesce("ip", '')), '[^[:alnum:]]+'));
