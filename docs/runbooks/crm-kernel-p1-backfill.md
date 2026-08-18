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

**Why not `CONCURRENTLY` here.** Postgres rejects `CREATE INDEX CONCURRENTLY`
inside a transaction (`ERROR: 25001`). Prisma wraps a migration in one
transaction whenever the file has more than one statement
([prisma#22922](https://github.com/prisma/prisma/issues/22922),
[prisma#10601](https://github.com/prisma/prisma/discussions/10601)). This
file has 29 DDL statements. Prisma only skips the wrapper for a
single-statement migration, so using `CONCURRENTLY` would require
splitting 13 index statements into their own migrations (or an
unsupported disable-transaction hatch this repo does not have — there is
zero `CONCURRENTLY` usage on `main`). That would destabilize an unshipped
migration and enlarge the `main`/`release` gap the rehearsal already has
to apply. **Not safely achievable in this PR. Leave the blocking
`CREATE INDEX` statements as they are.**

## Related

- Dual-read fallback: `src/lib/crm/registry.ts` (`resolveSubjectKindKey`)
- Org-create seed: `src/lib/organization.ts` (`getOrCreateOrganization`)
- Partner-contacts precedent: `scripts/backfill-org-partner-contacts.ts`
