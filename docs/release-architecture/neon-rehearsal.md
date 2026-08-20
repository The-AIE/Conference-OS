# Neon schema rehearsal (CI)

**Issue:** [#585](https://github.com/The-AIE/conference-os/issues/585) (apply) + [#1417](https://github.com/The-AIE/conference-os/issues/1417) (executed rollback)  
**Pipeline stage:** Rehearsal in [staged-promotion-pipeline.md](./staged-promotion-pipeline.md)  
**Workflow:** `.github/workflows/schema-migration-guard.yml` → job `neon-schema-rehearsal`

When a pull request touches any path under `prisma/**`, CI creates an instant
Neon **copy-on-write** branch off the dedicated `schema-rehearsal-baseline`
branch in the **nonproduction** Neon project, captures that baseline schema,
applies committed migrations with `prisma migrate deploy` (same path as
`scripts/build.mjs` on Vercel), runs `npx vitest run` against that branch,
reverse-diffs and **executes** a rollback of the PR's schema delta, fails the
job if the post-rollback schema does not match the pre-apply capture, and
always deletes the branch. Merge to `main` still applies schema on shared
nonproduction via the guarded Vercel build; this job is the pre-merge safety
net so a bad migration fails the PR instead of the Integration Preview
deploy. Production apply is a separate, authorized `release`-pinned path.

Non-schema PRs never run the rehearsal job and never require Neon secrets.

## Secrets Mark must provision

Add these as **repository** GitHub Actions secrets
(`Settings → Secrets and variables → Actions`):

| Secret | Value | Where to get it |
|---|---|---|
| `NEON_API_KEY` | Neon API key (Bearer token) | [Neon Console → Account → API keys](https://console.neon.tech/app/settings/api-keys) — org or personal key with branch create/delete on the **nonproduction** project |
| `NEON_PROJECT_ID` | Nonproduction Neon project id | Neon Console → `conference-os-nonprod` → Settings (also on the Vercel Preview / Development scope as `NEON_PROJECT_ID`). Rehearsals never point at Production. |

Until both secrets are set, **any PR that changes `prisma/**` fails** the
`Neon schema rehearsal` job with an explicit error naming the missing secret(s).
PRs that do not touch `prisma/**` are unaffected.

`NEON_API_KEY` is step-scoped on the Neon controller steps only (create /
delete). Capture, apply, test, and rollback never receive it — PR-head code
must not see the management credential.

### Optional verification after provisioning

1. Open a draft PR that only touches a harmless file under `prisma/` (or re-run
   checks on an existing schema PR).
2. Confirm the job creates a branch named
   `ci-rehearsal-pr-<n>-<run_id>-<attempt>`, captures, migrates, tests, rolls
   back, and deletes it.
3. In the job log, grep `NEON_REHEARSAL_ROLLBACK_RESULT=`. `PASS` means a
   rollback SQL script was executed, the observed `_prisma_migrations` delta
   covers the captured pending set, and the post-rollback dump/catalog matched
   the pre-apply capture. `SKIP` means nothing was executed (empty reverse-diff)
   **and** capture recorded an empty pending set — that is not a verified undo,
   and CI must not accept it when pending migrations were captured. `FAIL` means
   the round-trip did not restore the capture, SQL ran with COUNT=0, the
   captured pending set was non-empty while nothing executed, or the observed
   delta does not cover the captured pending set. Confirm the
   `neon-rehearsal-rollback-*` artifact names the migrations, duration, and
   that result.
4. In the Neon Console, confirm no orphaned `ci-rehearsal-pr-*` branches remain
   (branches also set `expires_at` ~6 hours out as a safety net).

## What the job does (flow)

```text
detect-prisma-paths ──prisma/** unchanged──► skip rehearsal (success)
        │
        └── prisma/** changed
                │
                ▼
        secrets present? ──no──► FAIL (loud; names NEON_API_KEY / NEON_PROJECT_ID)
                │ yes
                ▼
        Neon API: create COW branch off schema-rehearsal-baseline (+ read_write endpoint)
                │
                ▼
        connection_uri (masked; never logged) → DATABASE_URL
                │
                ▼
        capture pre-apply schema (prisma db pull + migrate diff + pg catalog)
                │
                ▼
        prisma migrate deploy + zero-drift migrate diff
                │
                ▼
        npx vitest run
                │
                ▼
        rollback: prisma migrate diff (live DB → captured pre-apply) --script
                  + prisma db execute + dump/catalog compare
                  PASS  if SQL was executed, COUNT>0, captured pending is
                        covered by the observed delta, and post-rollback =
                        pre-apply (dump + catalog)
                  SKIP  if nothing was executed AND captured pending was empty
                  FAIL  if post-rollback ≠ pre-apply, the pre-apply catalog
                        baseline is missing while a DB connection is available,
                        the applied/pending set cannot be determined,
                        pending-migrations.json is missing or malformed,
                        captured pending is non-empty while nothing executed,
                        the observed delta does not cover captured pending, or
                        SQL ran with COUNT=0
                │
                ▼
        ALWAYS: upload rollback evidence artifact (if: always())
                │
                ▼
        ALWAYS: DELETE Neon branch (if: always(); expires_at backup)
```

## Executed rollback (#1417)

Tier-2 schema evidence requires a rollback that was **performed**, not
described. The rehearsal does that on the same throwaway branch:

1. **Capture** before apply — `prisma db pull --print` (rollback target),
   `prisma migrate diff --from-empty --to-config-datasource --script`
   (SQL dump), and a `pg` catalog fingerprint (columns including
   `ordinal_position`, indexes, enums, ordinary functions, CHECK
   constraints, triggers, and views including materialized views). The
   applied/pending set is read from `_prisma_migrations` plus the
   filesystem migration directories — not from `prisma migrate status`. A
   missing table, a query error, or a malformed result fails closed (it
   does **not** become an empty pending list). `(none)` means none, never
   unknown. The catalog file is written only when a DB connection is
   available; rollback later treats that file as required whenever it can
   query. `pending-migrations.json` is required at rollback the same way:
   missing or malformed is FAIL, not an empty pending list. Rollback
   evidence names the post-apply minus pre-apply `_prisma_migrations`
   delta. An executed rollback with COUNT=0 is FAIL, not PASS. A
   non-empty captured pending set with nothing executed is FAIL, not SKIP.
   An observed delta that does not cover the captured pending set is FAIL.
2. **Apply** — unchanged `prisma migrate deploy` + zero-drift verify.
3. **Rollback** — `prisma migrate diff --from-config-datasource
   --to-schema <captured pre-apply.prisma> --script`, sanitize away any
   `_prisma_migrations` statements, `prisma db execute`. Reverse-diff needs
   no per-migration `down.sql`; existing historical migrations without one
   are not replayed backwards.
4. **Compare** — recapture the SQL dump and catalog; fail the job if either
   differs from the pre-apply snapshot. A `DROP COLUMN` with no restore path
   (empty reverse-diff, or a restored column that lands at a new
   `ordinal_position`) is a failure, not a skip. If a DB connection is
   available and `pre-apply-catalog.json` is missing, the stage fails closed
   (it does not treat "no baseline" as "matches baseline"). This is **not**
   a byte-identical restore of the whole database. Prisma `migrate diff`
   does not represent CHECK constraints, triggers, views, materialized
   views, RLS policies, extensions, grants, comments, or non-`public`
   objects. The supplemental catalog covers columns, indexes, enums,
   ordinary functions, CHECK constraints, triggers, and views
   (including materialized views). RLS policies, extensions, grants,
   comments, and non-`public` objects are still outside the comparison
   surface — a leftover object in those classes would not fail the round
   trip.
5. **Evidence** — greppable log lines
   `NEON_REHEARSAL_ROLLBACK_BEGIN` … `NEON_REHEARSAL_ROLLBACK_END` naming
   what was rolled back, how long it took, and `PASS` / `FAIL` / `SKIP`.
   `PASS` is emitted only when rollback SQL was executed, the observed
   delta covers the captured pending set, and the dump/catalog matched.
   `SKIP` is emitted only when nothing was executed **and** the captured
   pending set was empty (empty reverse-diff and a matching dump) —
   grepping `NEON_REHEARSAL_ROLLBACK_RESULT=PASS` must not match that run,
   and `SKIP` must not take the required check green when capture recorded
   pending migrations. Diff body lines are indented so PR-controlled
   schema/catalog text cannot forge an evidence key. The same text is the
   job summary and the `neon-rehearsal-rollback-*` artifact (`evidence.txt`).

Helper: `scripts/neon-rehearsal-rollback.mjs` (`capture` / `rollback`).

## Safety constraints

- **No new npm deps** — branch lifecycle uses `curl` + `jq` against the Neon
  HTTP API only. Rollback uses Prisma CLI + the existing `pg` package.
- **Connection strings are masked** (`::add-mask::`) and never printed; logs
  show only the hostname. The helper redacts URLs from Prisma stderr.
- **Production is not mutated** — only a child branch of the nonproduction
  `schema-rehearsal-baseline` receives `migrate deploy` or the rollback SQL.
- **Cleanup always runs** — primary delete on success/failure; `expires_at` if
  delete fails. Capture / rollback failures cannot skip the delete step.
- **Role/database defaults:** `neondb` / `neondb_owner` (nonproduction defaults
  in `docs/DEPLOYMENT.md`). If Neon renames the owner role, update the workflow
  `NEON_ROLE_NAME` env.

## Related

- [Staged promotion pipeline](./staged-promotion-pipeline.md) — rehearsal stage design  
- [Migration safety checklist](./migration-safety-checklist.md) — #460 pre-promote checklist  
- [DEPLOYMENT.md](../DEPLOYMENT.md) — Production vs nonproduction Neon identity  
