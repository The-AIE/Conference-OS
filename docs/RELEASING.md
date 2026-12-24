# Releasing ConferenceOS

Lightweight release process (the near-term / Phase A scope of #293). This
document remains the authoritative runbook for cutting releases, hotfixes,
freeze windows, and rollback on the single production deployment.

**Release Manager (delivery control + promote/hotfix automation):**  
[runbooks/release-manager-protocol.md](./runbooks/release-manager-protocol.md)  
Scripts: `scripts/release-manager/` · Skill: `release-manager`  
The Release Manager may harden branch protection, Production env approvals,
promote, hotfix, freeze, and rollback — **but must not rotate `NEON_API_KEY`**
(owner-only).

**See also:**

- [ADR-001: Core packaging + pin/upgrade model](./adr/001-core-as-versioned-dependency.md)
  — decides how live event sites **pin** a core version (exact git tag) and
  **upgrade deliberately**. npm/package extraction is deferred until go criteria
  in that ADR are met; this runbook is **extended**, not replaced.
- [Versioning + changelog (multi-consumer)](./release-architecture/versioning-and-changelog.md)
  (#458) — PATCH/MINOR/MAJOR promises for pinned sites, upgrade-risk tags, and
  changelog skeleton. Complements (does not replace) the procedures below.
- [Core package boundary](./release-architecture/core-package-boundary.md) (#456)
  — what belongs in the versioned pin vs event-site surface.
- [Migration safety checklist](./release-architecture/migration-safety-checklist.md)
  (#460) — pre-merge / pre-promote checklist for schema-touching releases that
  can reach live event sites.
- [Staged promotion pipeline](./release-architecture/staged-promotion-pipeline.md)
  (#462) — rehearsal → freeze → promote → verify → rollback design (EPIC #293).

## Branch model

> **Verified 2026-07-27:** the canonical Vercel project's configured Production
> Branch is `release`. The canonical domain resolves to a deployment whose
> source ref is `release` and whose target is `production`. Git-linked `main`
> deployments have Preview targets and the `git-main` Preview alias.

| Branch | Deploys to | Purpose |
|---|---|---|
| `main` | Integration Preview (Vercel) | Integration. Every merge auto-deploys to nonproduction. |
| `release` | Production | Production advances deliberately from a reviewed, verified `main` SHA. |

> **Vercel setting:** Project → Settings → Git → **Production Branch = `release`**.
> Treat a change to that setting as release-infrastructure work requiring its
> own issue, review, and corresponding runbook update.

## Release source after public launch

From public launch onward, the owner cuts releases from this repository: tags are created on public `main`, and `.github/workflows/release.yml` (which runs on `v*` tag pushes) publishes them.

Downstream deployments pin to a release tag of this repository.

The earlier private release branch is frozen read-only once this repository is the sole release source for every production install.

`dev.conferenceos.io` already deploys from this repository's `release` branch (see `docs/DEPLOYMENT.md`). Retargeting `events.allthingsai.org` and archiving the earlier private repositories remain owner actions, tracked in #379. Changing a Vercel project's Git connection or Production Branch is an owner action in Vercel, not performed or enforced by this repository.

The migration apply source is separate from the Vercel setting. `controlledApplyBranch` in `config/install-database-map.json` selects the payload branch for `production-migrate`. For `conference-os-vercel` the value is `release`. For `conference-os-ata` the value is `ata/release`. Before the earlier private repositories are archived, the owner decides whether the ATA value changes and records the decision in `docs/DEPLOYMENT.md`.

Tags and downstream-setting changes are made by the repository owner; no contributor PR creates a tag.

## Versioning

Semver. `0.x` through beta, **`1.0` at GA** (after the launch-blockers — prod
Clerk keys #120, domain #99, deliverability #97, backups #90, EULA #107, GDPR
#140 — and payments/Mars). Keep `package.json` `version` in sync with the tag.

- `0.1.0` — first tagged baseline (Mercury features + Venus foundations).
- Minor bump per milestone (`0.2` Venus, …); patch bump per hotfix.

## Cut a release (normal path)

Until every production install uses this repository as its release source (see Release source after public launch), these steps describe the current production pin for installs already connected to this repository.

1. Pick a reviewed, green `main` commit (`SHA`) whose exact integration Preview
   is READY and whose affected journeys have been exercised.
   **Sponsor invitation grants (#870).** Before enabling these writes on
   any installation, [drain older writers and retain a compatible rollback
   build](architecture-notes/sponsor-invitation-grants.md#deployment-and-rollback).
   **Migration-first exception for #869.** Before advancing `release` or
   any install pin to a build that selects `EventSponsor.affiliateOrganizationId`,
   complete the [per-install migration and read checks](schema-delta.md#869-migration-before-traffic).
   Keep the old build serving traffic until verification passes on every
   affected database. This also applies to hotfixes and rollbacks that
   introduce this dependency. Do not wait for Production READY to migrate.
   **Sponsor entitlements (#874).** Preserve a promotable copy of the
   current build and complete the [per-install checks](schema-delta.md#874-release-checks)
   before advancing any pin to a build containing this migration.
2. Fast-forward `release` to it and tag:
   ```bash
   git fetch origin
   git checkout release && git merge --ff-only <SHA>
   git push origin release
   ```
3. Vercel deploys `release` to Production. Wait for the exact promoted SHA to
   report READY and exercise critical Production paths. If the release
   includes remaining schema changes, dispatch **Actions → `production-migrate`** from
   the default branch (`main`). The `install` input is a key of the
   committed install map (canonical key `conference-os-vercel`). An unknown
   key fails closed. The example file's pinned `slug` is `pinned`; that
   slug is what `promote-install.mjs --site` accepts, and it is not the
   workflow key. Read the key from the map you loaded. For the first run of a
   given span, set `rehearsal_target` to a Neon branch cloned from that
   install's production branch and inspect the log before an empty
   `rehearsal_target` apply against live production. The workflow is
   `workflow_dispatch`-only (not automatic on push to `release`). The
   running YAML and apply script come from the default branch; only
   `*/migration.sql` comes from the install's pin.
4. Tag the verified SHA. Pushing the tag triggers
   `.github/workflows/release.yml` → a GitHub Release with generated notes:
   ```bash
   git tag -a vX.Y.Z -m "vX.Y.Z — <summary>" <SHA>
   git push origin vX.Y.Z
   ```
5. Bump `package.json` `version` on `main` to the next dev version.

> `release` must only ever **fast-forward** from `main` (or take hotfix commits,
> below). Never force-push it.

## Security gate (every release)

Every release passes a hard security gate before the GitHub Release is created.

- **CI (enforced):** `.github/workflows/security-gate.yml` runs on PRs into
  `main`/`release`, on pushes to `release`, and is called by `release.yml` as a
  `needs:` — **the GitHub Release is not created if it fails.** It hard-fails on
  **critical** dependency CVEs (`npm audit`) and on **leaked secrets** (gitleaks),
  and reports **high** dependency CVEs + OSV-Scanner findings.
- **Local (before cutting):** run `npm run security:gate` (⇒ `scripts/security-gate.sh`).
- **Tightening:** `high` and OSV are report-only until the pre-existing high
  findings — including an unfixable transitive `sharp`/libvips CVE — are
  remediated. Once cleared, set `AUDIT_FAIL_LEVEL=high` to enforce highs too.
- **Not a fit — CVE-bench:** `ruvnet/CVE-bench` is an AI-agent *patching benchmark*
  (SWE-bench for security), not a scanner of this app; it cannot gate a release.

## Scale acceptance gate (major releases)

B29 / issue **#452**: before claiming a major release (or pre-event freeze) is
ready for a 10k-attendee class event, complete the checklist in
`docs/runbooks/scale-acceptance-gate.md`.

- **Thresholds + scenario matrix:** `tests/load/scale-acceptance.thresholds.json`
  and the runbook above (registration/checkout, schedule/agenda, check-in,
  broadcast enqueue with documented mock boundary).
- **Execution harness:** issue **#100** (`tests/load/event-day-spike.js` +
  `docs/runbooks/load-test.md`) — extend that suite for gaps; do not fork a
  parallel load program.
- **Prerequisites:** indexes (**#449**), pagination (**#450**), durable job
  queue (**#451**) under EPIC **#70** must land before a green run counts as
  B29 met.
- **Not this gate:** day-of 9am spike ops + external uptime monitors stay
  **#100**; public status page stays **#10**.

## Hotfix during a live event

Ship a fix to production **without** dragging in unfinished `main` work:

1. Branch from the production tag:
   ```bash
   git checkout -b hotfix/vX.Y.(Z+1) vX.Y.Z
   ```
2. Make the smallest safe fix. Tier C (money/consent/auth/security/schema) still
   gets cos-review. **Schema stays additive-only during an event** (never drop/
   rename/narrow — old and new code must both tolerate the DB).
3. Green gate (`prisma generate && tsc --noEmit && npm run build` + tests).
4. Merge into `release`, tag the patch, push:
   ```bash
   git checkout release && git merge --no-ff hotfix/vX.Y.(Z+1)
   git push origin release
   git tag -a vX.Y.(Z+1) -m "vX.Y.(Z+1) — hotfix: <what>" && git push origin vX.Y.(Z+1)
   ```
5. **Forward-port**: merge/cherry-pick the fix back into `main` so it isn't lost
   in the next release.

## Freeze window (live event in progress)

- Stop promoting `main` → `release`. Only **hotfixes** flow to production.
- No non-additive schema. Additive migrations apply via the #89 guarded pipeline
  (additive-diff guard + post-deploy zero-drift verify).
- Confirm Neon PITR readiness before the event (#90):
  - `npm run neon:pitr-status` exits 0 (production history ≥ 7 days; paid plan).
  - A nonprod restore drill has succeeded in the last 14 days:
    `npm run neon:restore-drill` (save the JSON receipt).
  - On-call has skimmed [docs/runbooks/neon-pitr-restore.md](./runbooks/neon-pitr-restore.md).
  - If status fails on Free / 6h history: Mark upgrades Neon and sets
    **Settings → Instant restore** on the canonical production Neon project
    from the committed install map (not the example sentinel, and not automatable).
- Full operator checklist for schema-touching work during or near freeze:
  [migration-safety-checklist.md](./release-architecture/migration-safety-checklist.md).
  Freeze signal + promote stages:
  [staged-promotion-pipeline.md](./release-architecture/staged-promotion-pipeline.md).

## Rollback

**Check sponsor grant compatibility first.** Once an invitation has granted
portal access, keep [receipt-aware writers](architecture-notes/sponsor-invitation-grants.md#deployment-and-rollback)
in service until all affected grants have been resolved. This restriction
applies to both rollback paths below.

- **Instant:** Vercel → Deployments → promote the previous production deployment.
- **By tag:** re-point `release` to the previous tag and push (only if no
  destructive migration ran in between — our migrations are additive, so old code
  tolerates the newer schema; data written by the rolled-back version remains).
- Never resolves by editing prod data directly.
- Decision tree (when each path is valid, including PITR escalation):
  [migration-safety-checklist.md § Rollback](./release-architecture/migration-safety-checklist.md#rollback-decision-tree).

### Decoupled production migration apply (#1290) — rollback story

As of #1290, **production schema apply is no longer inside the Vercel build**.
`scripts/build.mjs` still runs the read-only drift CHECK (destructive scan +
additive classification) and fails closed on non-additive/unknown live SQL, but
it does **not** call `prisma migrate deploy` when `VERCEL_ENV=production`.
Production apply is the post-release workflow
`.github/workflows/production-migrate.yml` →
`scripts/apply-production-migrations.mjs`, triggered manually
(`workflow_dispatch`-only — see [Cut a release](#cut-a-release-normal-path)
step 3). The workflow checks out the default branch as the trusted control
plane and copies only `*/migration.sql` from the install's pin
(`migration_lock.toml` stays trusted). Preview/Development still apply in
the build under the #678 advisory-lock policy.

That decoupling creates a brief window where **deployed code and production
schema can be one migration apart**. Rollback must account for both sides:

| Situation | What to do | What not to do |
|---|---|---|
| Bad **code** deploy; migration was additive and already applied | Instant Vercel promote / re-point `release` to previous tag. Old code must tolerate the newer additive schema (expand/contract). | Do not “undo” the migration by hand-editing `_prisma_migrations` or dropping columns. |
| Bad **code** deploy; migration apply job **failed** or has not run yet | Instant Vercel promote / re-point `release`. Schema is still on the previous version only if the failed migration ran in one transaction. A migration that Prisma applies statement by statement can leave earlier statements committed; inspect the schema and `_prisma_migrations` before assuming the previous version (see [crm-kernel-p1-backfill.md](./runbooks/crm-kernel-p1-backfill.md#badge-scan-migration-20261223201000-production-order-and-failed-apply)). Fix the migration on `main`, re-promote. | Do not force-run production-migrate against a broken SQL file. |
| Migration **applied**, new code depends on it, and you must roll code back | Only safe if the rolled-back code still works against the new schema (optional columns, dual-read, etc.). If it does not, this was an expand/contract violation — fix forward with a new release, or escalate to PITR (below). | Do not DROP/RENAME to “match” old code. |
| Migration applied data-destroying or irreversible shape (should be impossible: CI lint + drift gate + no override) | Treat as incident: stop promotes, freeze schema, open owner-led recovery. PITR / Neon branch restore per [neon-pitr-restore.md](./runbooks/neon-pitr-restore.md) if data was harmed. | Do not reintroduce `db push`. Do not edit prod rows as “rollback.” |
| Need to re-run apply after a transient failure | Actions → `production-migrate` → `Run workflow` (`workflow_dispatch`) from the default branch, same `install`, empty `rehearsal_target`. The script is idempotent (`migrate deploy` + zero-drift verify) only when no migration is recorded as failed. If one is, reconcile the schema and ledger first (see [crm-kernel-p1-backfill.md](./runbooks/crm-kernel-p1-backfill.md#badge-scan-migration-20261223201000-production-order-and-failed-apply)). | Do not paste Production `DATABASE_URL` into a laptop shell casually. Do not redispatch past a failed ledger row. |

**Forward-only schema rule (unchanged):** Prisma does not ship automatic
down-migrations. A “schema rollback” is always a **new forward migration**
(or PITR), never a reverse of the applied directory. The CI migration lint
rejects DROP / RENAME / type-narrowing / NOT NULL without default unless the
PR carries the `migration-override` label (and deploy-time exceptions still
require a hash-bound `prisma/schema-drift-exceptions.json` entry).

**Ordering:** migration directory names are validated at merge time against
the current tip of `main` (not hand-allocated timestamps). GitHub merge queue
is not enabled for this repo today; if it is turned on later, the ordering
check must evaluate the queue’s merge commit so order matches actual merge
state.

This is **not** the full staged-promotion pipeline (#462). It only decouples
production apply from the Vercel build while keeping single-branch deploy.

## Notes

- Production DB applies migrations via `prisma migrate deploy` (post-#89)
  through `.github/workflows/production-migrate.yml` /
  `scripts/apply-production-migrations.mjs` (#1290). The Vercel production
  build keeps the additive/destructive drift CHECK in `scripts/build.mjs` but
  does not apply. Preview/dev still apply in the build when drift is pending
  (#678).
- Before that deploy, `scripts/build.mjs` (preview and development) and
  `scripts/apply-production-migrations.mjs` (production, after the host and
  identity guards and before the drift diff) run a ledger-rename preflight.
  It rewrites `_prisma_migrations.migration_name` for two volunteer migrations
  whose directories were renamed in place and whose SQL bytes did not change:
  `20261114213200_volunteer_interest_program` to
  `20261105193300_volunteer_interest_program`, and
  `20261114213300_volunteer_same_event_constraints` to
  `20261105200345_volunteer_same_event_constraints`. The rewrite runs only when
  the old name is recorded and the new name is not, leaves the checksum
  untouched, and fails closed if both names are already recorded. It does
  nothing when `_prisma_migrations` is missing or the database already has
  only the new names. Remove the preflight once no database still carries the
  old names.
- Production and preview Neon project ids are the canonical install's
  `neon.production.projectId` and `neon.preview.projectId` in the runtime
  install map. The example file's `example-prod-1234`,
  `example-conf-production`, and `example-preview-1234` are not live ids.
  Forks replace the example file with their own committed map. Owner-only restriction +
  credential rotation for the Production resource: #229 and
  `docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md`.
