-- Read-only #862 deployment check. Continue only if ready is true.
-- Record index_state for the rollback rehearsal. No invite details leave the database.
WITH checks AS (
  SELECT
    current_setting('server_version_num')::integer >= 150000 AS supports_column_set_null,
    (SELECT count(*) FROM "PartnerOnboardingInvite" i
     WHERE i."eventSponsorId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "EventSponsor" e
       WHERE e.id = i."eventSponsorId" AND e."sponsorId" = i."sponsorId"
     )) AS mismatches,
    CASE
      WHEN to_regclass('"EventSponsor_id_sponsorId_key"') IS NULL THEN 'absent'
      WHEN EXISTS (
        SELECT 1 FROM pg_index
        WHERE indexrelid = to_regclass('"EventSponsor_id_sponsorId_key"')
          AND indrelid = '"EventSponsor"'::regclass
          AND indisunique AND indisvalid AND indisready AND indislive AND indimmediate
          AND indpred IS NULL AND indexprs IS NULL
          AND pg_get_indexdef(indexrelid) = format(
            'CREATE UNIQUE INDEX "EventSponsor_id_sponsorId_key" ON %I."EventSponsor" USING btree (id, "sponsorId")',
            current_schema()
          )
      ) THEN 'reuse'
      ELSE 'incompatible'
    END AS index_state
)
SELECT *, supports_column_set_null AND mismatches = 0 AND index_state <> 'incompatible' AS ready
FROM checks;
