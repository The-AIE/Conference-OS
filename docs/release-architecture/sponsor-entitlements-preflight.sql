-- #874, read only. Run in the target schema before applying the migration.
-- Require five ready rows. Save index_state and index_oid for each parent.
WITH parents AS (
  SELECT parent, parent || '_id_eventId_key' AS key_name
  FROM unnest(ARRAY[
    'EventSponsor', 'RegistrationQuestion', 'SponsorAddOn', 'SponsorTier', 'TicketType'
  ]) AS parent
), objects AS (
  SELECT parent, key_name,
    to_regclass(format('%I.%I', current_schema(), parent)) AS parent_oid,
    to_regclass(format('%I.%I', current_schema(), key_name))::oid AS index_oid
  FROM parents
), checks AS (
  SELECT parent, index_oid,
    CASE
      WHEN index_oid IS NULL THEN 'absent'
      WHEN EXISTS (
        SELECT 1 FROM pg_index
        WHERE indexrelid = index_oid AND indrelid = parent_oid
          AND indisunique AND indisvalid AND indisready AND indislive AND indimmediate
          AND indpred IS NULL AND indexprs IS NULL
          AND pg_get_indexdef(indexrelid) = format(
            'CREATE UNIQUE INDEX %I ON %I.%I USING btree (id, "eventId")',
            key_name, current_schema(), parent
          )
      ) THEN 'reuse'
      ELSE 'incompatible'
    END AS index_state,
    parent_oid IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM unnest(ARRAY[
        'SponsorTicketClass', 'SponsorEntitlementPolicy', 'SponsorTicketRule',
        'SponsorEntitlementSource', 'SponsorTicketAllowance'
      ]) AS new_object
      WHERE to_regtype(format('%I.%I', current_schema(), new_object)) IS NOT NULL
         OR to_regclass(format('%I.%I', current_schema(), new_object)) IS NOT NULL
    ) AS objects_ready
  FROM objects
)
SELECT parent, index_oid, index_state, objects_ready AND index_state <> 'incompatible' AS ready
FROM checks
ORDER BY parent;
