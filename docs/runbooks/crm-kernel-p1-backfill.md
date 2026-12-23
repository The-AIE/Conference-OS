# Runbook: CRM kernel P1 companion backfill + pipeline seed

**Migration:** `20260817210000_crm_kernel_p1_subject_registry`  
**Script:** `scripts/backfill-crm-kernel-p1.ts`  
**Shared ensure:** `src/lib/crm/ensure-sponsor-pipeline.ts` (also called from org-create)

This is the operator procedure for the CRM kernel P1 data step. The
generic expand-then-backfill policy lives in
[`docs/release-architecture/migration-safety-checklist.md`](../release-architecture/migration-safety-checklist.md)
(Backfill strategy). This file is the runbook because it has a specific
script, a dry-run contract, a receipt query, and a lock-impact note for
the #1375 rehearsal.

## Why the migration is DDL-only

The migration adds nullable companion columns (`subjectKindKey` /
`appliesToRoleKey` / `pipelineStageId`) and the net-new `CrmPipeline` /
`CrmPipelineStageDef` tables. It does **not** UPDATE or INSERT rows.

Companion reads fall back to the frozen Prisma enum when the string
column is still null (`resolveSubjectKindKey` in `src/lib/crm/registry.ts`).
A delayed backfill is therefore benign — it is not an outage.

## When to run, relative to deploy

1. **Expand first.** Let `prisma migrate deploy` apply
   `20260817210000_crm_kernel_p1_subject_registry` on the target
   environment (nonprod Integration Preview after merge to `main`;
   Production only after an authorized `release` promote +
   `production-migrate`).
2. **Dry-run** the script against that same database.
3. **Apply** once the dry-run counts look right.
4. **Confirm the receipt** (below).
5. Organizations created after the migration are seeded by
   `ensureSponsorDealPipeline` on org-create (`getOrCreateOrganization`,
   `saveOrganization`, `saveFirstRunOrgIdentity`, `seed-organization`).
   The script remains the healer for rows that existed at apply time.

Do **not** put the UPDATEs/INSERTs back into the migration. That shape
forced 17 hash-bound entries into `prisma/schema-drift-exceptions.json`
for a lint that `prisma migrate diff` never sees.

## Dry-run first

```bash
npx tsx scripts/backfill-crm-kernel-p1.ts
```

Default is dry-run. Prints a JSON receipt with per-table `remainingNulls`
and `pipelines.missingPipelines` / `missingStages`. Writes nothing.

```bash
npx tsx scripts/backfill-crm-kernel-p1.ts --apply
npx tsx scripts/backfill-crm-kernel-p1.ts --apply --batch-size=100
```

`--apply` writes companion columns (`WHERE dest IS NULL`, batched) and
ensures the `sponsor_deal` pipeline + seven stages per Organization.
Re-runs are a no-op on data: already-filled companions stay put, and
`ensureSponsorDealPipeline` re-reads the **real** pipeline row (it does
not parent stages off a synthesized `crmpl_<orgId>` id).

## Completion receipt

The script writes one `AuditLog` row on every successful `--apply`:

| Field | Value |
|---|---|
| `actorType` | `SYSTEM` |
| `actorId` | `backfill-crm-kernel-p1` |
| `action` | `crm.kernel_p1.backfill.complete` |
| `entityType` | `migration` |
| `entityId` | `20260817210000_crm_kernel_p1_subject_registry` |
| `diff` | the JSON receipt (`complete: true` when remaining nulls and missing pipelines/stages are all zero) |

**Why AuditLog, not a new table.** Schema is frozen for this PR. `AuditLog`
is the existing append-only, queryable receipt table (`SYSTEM` actor is
already used by check-in reconciliation, Inngest, and link-check). A
second apply appends another row; the latest one is the current receipt.

```sql
SELECT id, "createdAt", diff
FROM "AuditLog"
WHERE action = 'crm.kernel_p1.backfill.complete'
  AND "entityId" = '20260817210000_crm_kernel_p1_subject_registry'
ORDER BY "createdAt" DESC
LIMIT 1;
```

The data invariant is the other half of the receipt — this query must
return zero rows after a complete apply:

```sql
SELECT 'CrmContactLink' AS tbl, COUNT(*) FROM "CrmContactLink" WHERE "subjectKindKey" IS NULL
UNION ALL SELECT 'CrmContactCollision', COUNT(*) FROM "CrmContactCollision" WHERE "incomingSubjectKindKey" IS NULL
UNION ALL SELECT 'CrmNote', COUNT(*) FROM "CrmNote" WHERE "subjectKindKey" IS NULL
UNION ALL SELECT 'CrmTask', COUNT(*) FROM "CrmTask" WHERE "subjectKindKey" IS NULL
UNION ALL SELECT 'CrmTagAssignment', COUNT(*) FROM "CrmTagAssignment" WHERE "subjectKindKey" IS NULL
UNION ALL SELECT 'CrmActivity', COUNT(*) FROM "CrmActivity" WHERE "subjectKindKey" IS NULL
UNION ALL SELECT 'SupportCase', COUNT(*) FROM "SupportCase" WHERE "subjectKindKey" IS NULL AND "subjectKind" IS NOT NULL
UNION ALL SELECT 'CrmDeliverableTemplate', COUNT(*) FROM "CrmDeliverableTemplate" WHERE "appliesToRoleKey" IS NULL AND "appliesToRole" IS NOT NULL
UNION ALL SELECT 'CrmDeliverable', COUNT(*) FROM "CrmDeliverable" WHERE "subjectKindKey" IS NULL
UNION ALL
SELECT 'Organization.missing_sponsor_deal', COUNT(*)
FROM "Organization" o
LEFT JOIN "CrmPipeline" p
  ON p."organizationId" = o."id" AND p."key" = 'sponsor_deal'
WHERE p."id" IS NULL;
```

`complete: true` in the AuditLog `diff` is the machine-verifiable flag.
The SQL above is what a later job can assert against without parsing JSON.

## CREATE INDEX CONCURRENTLY — finding (do not force)

The migration creates 13 indexes with plain `CREATE INDEX` / `CREATE UNIQUE INDEX`.
Those take a `SHARE` lock: reads continue, writes (`INSERT`/`UPDATE`/`DELETE`)
block for the build. Expected lock impact is proportional to table size
on `CrmContactLink`, `CrmNote`, `CrmTask`, `CrmTagAssignment`,
`CrmActivity`, `SupportCase`, `CrmDeliverable`, and `EventSponsor`. The
#1375 rehearsal should time those statements on a live-size copy.

**Why not `CONCURRENTLY` here.** This section used to say Prisma wraps any
multi-statement migration in one transaction, so `CREATE INDEX CONCURRENTLY`
(which Postgres rejects inside a transaction, `ERROR: 25001`) couldn't be
used. In the pinned Prisma 7.10.1, `prisma migrate deploy` sends a
migration's statements one at a time with no outer transaction **when its SQL
parser (`split_script_into_statements`) accepts the entire file**.
The fallback is in the Prisma 7.10.1 source:
`schema-engine/connectors/sql-schema-connector/src/flavour/postgres/connector/native/mod.rs`
applies each returned statement with its own `simple_query` call (lines 155-160),
and `split_script_into_statements` returns the original script as its only item
when parsing fails (lines 242-243; the
`split_script_into_statements_invalid_sql_fallback` test at lines 581-586 asserts
this) ([prisma-engines 7.10.1 source](https://github.com/prisma/prisma-engines/blob/7.10.1/schema-engine/connectors/sql-schema-connector/src/flavour/postgres/connector/native/mod.rs#L242-L243)). If parsing fails (for example, an unsupported `DO $ ... $;`
block), Prisma falls back to sending the whole script in one `simple_query`
call, which PostgreSQL executes inside an implicit transaction where
`CREATE INDEX CONCURRENTLY` fails and an error can roll back earlier
statements. On a throwaway Postgres 16 database, a plain two-statement
migration whose second statement fails leaves the first table applied, and a
plain `CREATE TABLE` followed by `CREATE INDEX CONCURRENTLY` applies cleanly.

So `CONCURRENTLY` is available to a multi-statement migration only when every
statement in the file is accepted by Prisma's SQL parser (avoid mixing
`CONCURRENTLY` with parser-unsupported blocks like `DO $`). On failure,
inspect the database to verify which statements were actually applied (the
statement-by-statement path leaves earlier statements applied, while the
`simple_query` fallback can roll them back), then run only the remaining
statements and call `prisma migrate resolve --applied <name>`. This P1
migration has already shipped with blocking
`CREATE INDEX` statements, and an applied migration is never edited; the
lock impact above stands for it. A later migration that needs a non-blocking
index build can use `CONCURRENTLY`. A failed concurrent build leaves an
`INVALID` index behind: drop it before re-running the statement, since
`IF NOT EXISTS` would skip the invalid index rather than rebuild it.

## Badge-scan migration (20261223201000): production order and failed apply

This section covers `prisma/migrations/20261223201000_badge_scan_and_sponsor_reps`
(#119). Production apply stays an authorized release-captain action.

**Apply and verify before the new build serves production traffic.** The
normal release path advances `release`, waits for the Vercel Production
deployment to be READY, and only then dispatches `production-migrate`
(`docs/RELEASING.md`, "Cut a release", step 3). At this migration's head the
generated Prisma client selects the new `Event.badgeScanEnabled`,
`Event.badgeScanMode`, and `Lead` columns on default reads, so existing paths
that do not use badge scanning (the tracks page, the non-demo sponsor lead
list, legacy booth capture) fail if the new build serves traffic before those
columns exist. A partial apply that stops after the `Lead` columns and before
the final `Event` alteration leaves the `Event` reads failing the same way.

For a schema change like this one, use this order instead:

1. After the change is on `main` and its integration Preview has applied the
   migration and passed zero-drift verification, dispatch
   **Actions → `production-migrate`** from `main` with `payload_sha` set to
   that reviewed `main` commit (full 40-hex), first with a rehearsal target,
   then against production. The workflow checks out `payload_sha` directly
   and only requires the pinned migration list to be an ordered prefix of the
   trusted `main` tree (`.github/workflows/production-migrate.yml`), so the
   migration can be applied while `release` still points at the previous
   build. The previous build tolerates the additive tables, nullable or
   defaulted columns, and new enum value.
2. Verify on the production database that the ledger row finished and the new
   columns exist (queries below).
3. Only then fast-forward `release` to that commit, wait for READY, and
   exercise the critical production paths.

**Recovering a failed apply.** The migration runs statement by statement (see
its header), so a failure part-way leaves earlier statements committed and
records the migration as failed in `_prisma_migrations`. Redispatching
`production-migrate` does not fix that: `prisma migrate deploy` stops on the
failed record and does not resume at the first unapplied statement. An
authorized operator reconciles it:

1. Confirm the target is the intended production database, then read the
   ledger row:

   ```sql
   SELECT migration_name, started_at, finished_at, rolled_back_at, applied_steps_count
   FROM "_prisma_migrations"
   WHERE migration_name = '20261223201000_badge_scan_and_sponsor_reps';
   ```

   A row with `finished_at` set is complete. A row with `finished_at` null and
   `rolled_back_at` null is the failed record.
2. Tell an incomplete schema from a complete schema with an unresolved ledger
   entry by checking the objects the migration creates, in file order:

   ```sql
   SELECT to_regclass('"BadgeToken"') AS badge_token,
          to_regclass('"EventSponsorRep"') AS sponsor_rep,
          to_regclass('"BadgeScanDisclosure"') AS disclosure,
          to_regclass('"Registration_id_eventId_key"') AS registration_key,
          to_regclass('"Lead_registrationId_eventSponsorId_key"') AS lead_key;
   SELECT column_name FROM information_schema.columns
   WHERE table_name = 'Lead'
     AND column_name IN ('assignedAt', 'assignedToUserId', 'capturedByUserId', 'registrationId');
   SELECT column_name FROM information_schema.columns
   WHERE table_name = 'Event'
     AND column_name IN ('badgeScanEnabled', 'badgeScanMode');
   SELECT conname FROM pg_constraint WHERE conname LIKE 'BadgeToken_%' OR conname LIKE 'BadgeScanDisclosure_%'
     OR conname IN ('EventSponsorRep_eventSponsorId_fkey', 'Lead_registrationId_fkey');
   ```

   Also check `pg_index.indisvalid` for each index the migration creates; a
   failed build can leave an invalid index.
3. **Incomplete schema:** roll forward. Run the statements that are not yet
   applied, in file order, from the committed `migration.sql`. Do not re-run
   statements that already applied (`ALTER TYPE ... ADD VALUE` and the
   `CREATE` statements fail if repeated). Then go to step 5.
4. **Complete schema, failed ledger row:** change nothing in the schema.
5. Before recording completion, repeat the checks in step 2 and confirm every
   object exists and every index is valid. Then mark the migration applied:

   ```bash
   prisma migrate resolve --applied 20261223201000_badge_scan_and_sponsor_reps
   ```

   If nothing from the migration applied, use
   `prisma migrate resolve --rolled-back 20261223201000_badge_scan_and_sponsor_reps`
   instead and redispatch `production-migrate`.
6. Redispatch `production-migrate` for the same `install` and confirm it
   reports zero drift. Keep the new build off production traffic until this
   verification passes.

## Related

- Dual-read fallback: `src/lib/crm/registry.ts` (`resolveSubjectKindKey`)
- Org-create seed: `src/lib/organization.ts` (`getOrCreateOrganization`)
- Partner-contacts precedent: `scripts/backfill-org-partner-contacts.ts`
