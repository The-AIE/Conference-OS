-- #869. Read-only, before applying the migration. Record index_state for rollback.
-- Require ready = true. An unexpected existing column or key needs inspection.
WITH checks AS (
  SELECT
    current_setting('server_version_num')::integer >= 150000 AS supports_column_set_null,
    NOT EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = '"EventSponsor"'::regclass
        AND attname = 'affiliateOrganizationId' AND NOT attisdropped
    ) AND to_regclass('"EventSponsor_affiliateOrganizationId_eventId_key"') IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = '"EventSponsor"'::regclass
          AND conname = 'EventSponsor_affiliateOrganizationId_eventId_fkey'
      ) AS new_link,
    CASE
      WHEN to_regclass('"AffiliateOrganization_id_eventId_key"') IS NULL THEN 'absent'
      WHEN EXISTS (
        SELECT 1 FROM pg_index
        WHERE indexrelid = to_regclass('"AffiliateOrganization_id_eventId_key"')
          AND indrelid = '"AffiliateOrganization"'::regclass
          AND indisunique AND indisvalid AND indisready AND indislive AND indimmediate
          AND indpred IS NULL AND indexprs IS NULL
          AND pg_get_indexdef(indexrelid) = format(
            'CREATE UNIQUE INDEX "AffiliateOrganization_id_eventId_key" ON %I."AffiliateOrganization" USING btree (id, "eventId")',
            current_schema()
          )
      ) THEN 'reuse'
      ELSE 'incompatible'
    END AS index_state
)
SELECT *, supports_column_set_null AND new_link AND index_state <> 'incompatible' AS ready
FROM checks;
