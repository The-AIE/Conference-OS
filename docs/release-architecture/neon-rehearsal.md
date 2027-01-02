# Neon schema rehearsal (CI)

**Issue:** #585 (apply) + #1417 (executed rollback)  
**Pipeline stage:** Rehearsal in [staged-promotion-pipeline.md](./staged-promotion-pipeline.md)  
**Workflow:** `.github/workflows/neon-schema-rehearsal.yml` (`pull_request_target` caller) → `.github/workflows/neon-rehearsal-cow.yml` (reusable, pinned to a 40-hex SHA) → five jobs (`provision`, `apply`, `rehearse`, `verify`, `cleanup`) so `NEON_API_KEY` never shares a runner with PR code, PR migration SQL is applied with trusted prisma as data, and rollback runs on a runner that never executed PR code. Git-only migration guards remain in `.github/workflows/schema-migration-guard.yml` (`pull_request`) and do not receive `NEON_API_KEY`.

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
| `NEON_PROJECT_ID` | Nonproduction Neon project id | Neon Console → `the nonproduction resource named in the committed install map` → Settings (also on the Vercel Preview / Development scope as `NEON_PROJECT_ID`). Rehearsals never point at Production. |

Until both secrets are set, **any PR that changes `prisma/**` fails** the
`Neon schema rehearsal` job with an explicit error naming the missing secret(s).
PRs that do not touch `prisma/**` are unaffected.

`NEON_API_KEY` is **not** in the `pull_request`-triggered workflow. A
`pull_request` run executes the YAML at the event's merge ref, which includes
the PR's own edits, and same-repo PRs receive repository secrets — so a PR
that edits a secret-bearing `run:` block can exfiltrate the key (#1437).
Fork-withholding does not cover that case. Step-scoped `env:` keeps the key
away from *other* steps in the same trusted job; it is not a trust boundary
against rewriting the trusted step itself.

The in-repo fix is:

1. **Caller** `.github/workflows/neon-schema-rehearsal.yml` uses
   `pull_request_target`, so GitHub reads *this* file from the PR base /
   default branch, not from the merge ref.
2. **Callee** `.github/workflows/neon-rehearsal-cow.yml` is `workflow_call`
   only and is invoked as
   `The-AIE/conference-os/.github/workflows/neon-rehearsal-cow.yml@<40-hex SHA>`.
   GitHub resolves `{owner}/{repo}/.github/workflows/{file}@{ref}` at that
   ref, not at the caller commit (documented under Reuse workflows). Relative
   `./` or `$/` would follow the caller commit and is forbidden here. `@main`
   is a mutable ref and is rejected by `scripts/neon-rehearsal-trust.test.mjs`.
   The pin is a static string — `uses` does not accept contexts or expressions.
3. **Callee authenticates the caller** from GitHub-provided context (not
   inputs): `github.event_name` must be `pull_request_target` and
   `github.workflow_ref` must be this caller file at `refs/heads/main` or
   `refs/heads/release`. A same-repo `pull_request` workflow that passes
   `NEON_API_KEY` is refused before the key is placed in any step env.
   `operation: delete` resolves `cow/pr-<pr>-<run>` itself
   and never accepts an arbitrary supplied branch id.
4. **`NEON_API_KEY` never shares a runner with PR code (#1529).** `provision`
   creates the throwaway COW branch, captures the pre-apply schema, and
   outputs the child URI as `outputs.database_url` (masked; encoded so
   GitHub's masker does not replace the job output with `***`). That URI is
   not the project key. `apply` overlays the PR's `prisma/migrations/**` as
   git data, attests the pending PR migration ledger from a trusted git
   object diff (`HEAD..refs/pr-merge`; fail closed if `schema.prisma`
   changed with no added migration, or if an applied migration is edited
   or deleted), runs trusted `prisma migrate deploy`, requires every
   pending name recorded applied in `_prisma_migrations`, then captures
   the post-apply schema. Empty captures fail closed. `rehearse` (PR merge-ref, generate, vitest) and
   `verify` (live == trusted post-apply AND live ledger == attested
   pending set, then rollback of schema AND ledger) receive
   `DATABASE_URL` only. `cleanup` holds the key on a fresh runner and
   recomputes `cow/pr-<n>-<run>` from GitHub context. Before PR code runs,
   the child `neondb_owner` password is rotated (and the parent
   `schema-rehearsal-baseline` protected flag is read — a Neon protected parent
   does not inherit role passwords onto children).
5. **Cleanup fails closed.** The delete step is `if: always()` and a non-404
   delete error fails the job. A second `operation: delete` job is the
   cancellation belt. `expires_at` is a safety net, not success.

The SHA pin is defence in depth. It is **not** sufficient on a
`pull_request` caller: that caller YAML is still the merge ref, so a PR can
change `uses:` or add a new `${{ secrets.NEON_API_KEY }}` interpolation.
Do not move the key back onto `schema-migration-guard.yml`.

Dependabot is excluded from the rehearsal job: a lockfile or action bump
must not provision a live Neon COW branch (cost, and `npm ci` from an
untrusted lockfile). That reason holds on `pull_request_target`; it is not
the Dependabot-secret-store argument from the old `pull_request` job.

### Operator-only remainder (not enacted in-repo)

- **Option 2:** GitHub Environment with required reviewers on the job that
  holds `NEON_API_KEY`. A lane cannot create environments or attach
  protection rules. Moving the secret from repository secrets into that
  environment is also operator-only.
- **Option 3:** Scope the Neon credential to branch-create/delete on the
  **rehearsal / nonproduction** project only, so a leak cannot manage
  production. Mint/restrict that key in Neon Console; never paste it into
  chat or the repo.
- **Same class, out of scope for #1437:** `security-gate.yml` (`SNYK_TOKEN` on
  `pull_request`) and `neon-preview-cleanup.yml` (`NEON_API_KEY` on
  `pull_request: closed`). Filed as follow-ups, not fixed here.

### Optional verification after provisioning

1. Open a draft PR that only touches a harmless file under `prisma/` (or re-run
   checks on an existing schema PR).
2. Confirm the job creates a branch named
   `cow/pr-<n>-<run_id>`, captures, migrates, tests, rolls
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
4. In the Neon Console, confirm no orphaned `cow/pr-*` branches remain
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
        trusted apply: overlay PR prisma/migrations as data
                │
                ▼
        attest pending PR migration ledger from trusted git diff
        HEAD..refs/pr-merge (fail closed if schema.prisma changed with
        an empty added set, or if an applied migration is edited/deleted);
        prisma migrate deploy;
        require each pending name recorded applied in _prisma_migrations
                │
                ▼
        capture trusted post-apply schema (contents must be non-empty)
                │
                ▼
        npx vitest run (PR-tainted; DB-state claims are not the gate)
                │
                ▼
        live schema must equal trusted post-apply capture (fail closed)
        AND live _prisma_migrations delta == attested pending set
                │
                ▼
        rollback: prisma migrate diff (live DB → captured pre-apply) --script
                  + prisma db execute + dump/catalog compare
                  + restore _prisma_migrations by deleting only the verified
                    new row identities and requiring full baseline equality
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
   Prisma can introspect a composite foreign key as one-to-one when only a
   subset of its columns is unique, then reject its own output (P1012, #600).
   Capture changes only that relation's inverse optional field to a list; it
   preserves the scalar fields, foreign keys, and indexes. Before accepting
   a changed capture, it requires an empty Prisma diff against the live
   database. Unknown relation shapes remain unchanged, so parser errors
   still fail closed. Existing captures containing this invalid shape must
   be recreated before applying migrations.
2. **Apply** — attest pending PR migration ledger from a trusted git
   object diff (`git diff --raw -z --no-renames --abbrev=40 HEAD..refs/pr-merge -- prisma/migrations
   prisma/schema.prisma`), then bind overlaid bytes to the recorded PR blob OIDs,
   then unchanged `prisma migrate deploy` +
   require each pending name recorded applied in `_prisma_migrations`,
   with baseline row fingerprints unchanged and each new row checksum
   bound to the attested SQL blob, then zero-drift verify. A schema.prisma change with no added migration
   fails closed before deploy, as does editing or deleting an
   already-applied migration (filesystem-minus-live would miss both),
   as does a symlink/gitlink/executable at an allowlisted migration path
   (name-status has no mode; `--raw` does).
   The only legitimate no-op is no `prisma/migrations` change and no
   `prisma/schema.prisma` change.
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
- **Role/database defaults:** `neondb` / `neondb_owner`, set by `NEON_DB_NAME`
and `NEON_ROLE_NAME` in `.github/workflows/neon-rehearsal-cow.yml`. If Neon
renames the owner role, update that workflow environment.

## Related

- [Staged promotion pipeline](./staged-promotion-pipeline.md) — rehearsal stage design  
- [Migration safety checklist](./migration-safety-checklist.md) — #460 pre-promote checklist  
- [DEPLOYMENT.md](../DEPLOYMENT.md) — Production vs nonproduction Neon identity  
