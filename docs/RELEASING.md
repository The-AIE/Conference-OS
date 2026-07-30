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

## Versioning

Semver. `0.x` through beta, **`1.0` at GA** (after the launch-blockers — prod
Clerk keys #120, domain #99, deliverability #97, backups #90, EULA #107, GDPR
#140 — and payments/Mars). Keep `package.json` `version` in sync with the tag.

- `0.1.0` — first tagged baseline (Mercury features + Venus foundations).
- Minor bump per milestone (`0.2` Venus, …); patch bump per hotfix.

## Cut a release (normal path)

1. Pick a reviewed, green `main` commit (`SHA`) whose exact integration Preview
   is READY and whose affected journeys have been exercised.
2. Fast-forward `release` to it and tag:
   ```bash
   git fetch origin
   git checkout release && git merge --ff-only <SHA>
   git push origin release
   ```
3. Vercel deploys `release` to Production. Wait for the exact promoted SHA to
   report READY, exercise critical Production paths, and inspect the guarded
   Production migration log when the release includes schema changes.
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
    **Settings → Instant restore** on `quiet-dust-32833531` (not automatable).
- Full operator checklist for schema-touching work during or near freeze:
  [migration-safety-checklist.md](./release-architecture/migration-safety-checklist.md).
  Freeze signal + promote stages:
  [staged-promotion-pipeline.md](./release-architecture/staged-promotion-pipeline.md).

## Rollback

- **Instant:** Vercel → Deployments → promote the previous production deployment.
- **By tag:** re-point `release` to the previous tag and push (only if no
  destructive migration ran in between — our migrations are additive, so old code
  tolerates the newer schema; data written by the rolled-back version remains).
- Never resolves by editing prod data directly.
- Decision tree (when each path is valid, including PITR escalation):
  [migration-safety-checklist.md § Rollback](./release-architecture/migration-safety-checklist.md#rollback-decision-tree).

## Notes

- Production DB applies migrations via `prisma migrate deploy` (post-#89) with the
  additive guard + post-verify in `scripts/build.mjs`.
- Prod = Neon `quiet-dust-32833531` (Vercel Marketplace resource
  `neon-aquamarine-mountain`); staging/preview = `late-bird-18331789`
  (Marketplace resource `conference-os-nonprod`). Owner-only restriction +
  credential rotation for the Production resource: #229 and
  `docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md`.
