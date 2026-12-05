# Runbook: Neon PITR backups + restore drill (#90)

Audience: Mark (or an on-call operator) before a live event, and any agent
verifying backup readiness. ConferenceOS production data lives on Neon Postgres;
there is no separate application-level backup. Recovery is **Neon instant
restore** (point-in-time history + branch restore).

This runbook's npm commands use the maintainers' private install inventory.
Self-hosters using plain PostgreSQL should follow the
[pg_dump/pg_restore procedure](../user/self-hosting.md#back-up-plain-postgresql).
Owners of a separate Neon project can use the direct `neonctl` commands below
with their own project and branch identifiers.

Related: [production-setup.md](./production-setup.md), [RELEASING.md](../RELEASING.md)
freeze window, backlog I-5 / GitHub #90.

## Why this exists

A week-of failure (bad migration, accidental mass delete, corrupted rows) is
only recoverable if:

1. Neon is **retaining enough history** (multi-day, not Free's 6 hours), and
2. Someone has **actually created a restore branch** before and knows the
   commands under stress.

This repo ships the check + a non-destructive nonprod drill. **Extending
history past Free-plan limits is a Neon billing / console action Mark owns.**

## Canonical projects

Read both ids from the committed install map (canonical install
`conference-os-vercel`). `config/install-database-map.example.json` is
fictional. Its sentinels are not live hosts. A missing, unparseable, or
example-valued map does not identify a database, and the drill refuses
an `example-` project id.

| Role | Map field | Notes |
|---|---|---|
| **Production** | `neon.production.projectId` | Vercel Production `DATABASE_URL`. Primary branch is `neon.production.branch`. |
| **Nonprod** | `neon.preview.projectId` | Preview + Development only. Drill target. |

Never copy Production credentials into Preview/Development. See
[DEPLOYMENT.md](../DEPLOYMENT.md). The example file's project ids
(`example-prod-1234`, `example-preview-1234`) and org id
(`org-example-00000000`) are not live.

## Current plan limits (as of Neon docs)

| Plan | Default history window | Configurable max |
|---|---|---|
| Free | 6 hours | 6 hours |
| Launch | 1 day | 7 days |
| Scale | 1 day | 30 days |

History is configured per project: **Settings → Instant restore → History window**.

## Agent-checkable pieces (no Mark required)

### 1. Status check

```bash
# Needs neonctl auth (neon auth) OR NEON_API_KEY
npm run neon:pitr-status
# or
node scripts/neon-pitr-status.mjs --min-hours 168   # 7 days
node scripts/neon-pitr-status.mjs --json
```

Exit `0` only when **production** history retention ≥ the gate (default 7 days)
and the plan can support that window. Free + 6h ⇒ exit `1` with upgrade steps.

### 2. Non-destructive restore drill (nonprod only)

```bash
npm run neon:restore-drill
# equivalent:
node scripts/neon-restore-drill.mjs
```

What it does:

1. Creates branch `pitr-drill-<UTC>` on **nonprod** from `main@<now−5m>`.
2. Waits until `current_state=ready`.
3. Fetches a connection string; runs `SELECT 1` if `psql` is installed.
4. Deletes the drill branch (pass `--keep` to inspect).

This proves that branch creation and connection health work; it is not a full
application-data restore. Use `--keep`, then start a separate application
instance as described in the
[self-hosting restore procedure](../user/self-hosting.md#restore-into-a-new-empty-database)
to validate restored application data.

What it **never** does:

- Restore or rewrite production `main`.
- Touch Vercel env vars.
- Run against the production project id without `--allow-prod-branch` (and that flag
  still only creates a disposable **child** branch). An `example-` project id is refused.

Record the JSON receipt (timestamp + branch id + steps) in the release notes or
a freeze checklist comment so “we rehearsed restore” is evidence, not folklore.

Unit tests (no network):

```bash
node --test scripts/neon-pitr-status.test.mjs scripts/neon-restore-drill.test.mjs
```

## Mark-only actions (billing + console)

These cannot be completed from application code.

### A. Upgrade Neon off Free (required for multi-day PITR)

1. Open [Neon Console](https://console.neon.tech) as the org that owns the
   canonical production project. The org id is `neonOrgId` in the runtime
   map. The example file's `org-example-00000000` is not a live org.
2. **Billing → change plan** → **Launch** (enough for 7-day history) or
   **Scale** (up to 30 days).
3. Confirm subscription is no longer `free_v3`.

Cost: history storage is billed as Neon “History” usage; longer windows cost
more. For a multi-day conference, **7 days on Launch** is the minimum bar this
runbook encodes.

### B. Set production history window ≥ 7 days

1. The canonical production project → **Settings → Instant restore**.
2. Set **History window** to **at least 7 days** (168 hours).
3. Save.
4. Re-run `npm run neon:pitr-status` until exit 0.

Optional: raise nonprod history if you want longer nonprod Time Travel; not
required for the #90 gate.

### C. (Optional) Protect the production branch

In Neon: mark production `main` as **protected** so casual resets are harder.
Does not replace the history window.

## Emergency restore (production) — human only

Use only during a real incident. Prefer creating a **restore branch for
inspection** before rewriting production.

### Option 1 — Inspect history without rewriting prod (preferred first step)

Record the intended recovery point in UTC with
`date -u +%Y-%m-%dT%H:%M:%SZ` and complete the rehearsal within the project's
history window (six hours on the documented Free plan). Install `neonctl`, run
`neonctl auth`, and obtain the project id, parent branch, and database name from
your own Neon project. The npm drill above still requires the maintainers'
private inventory.

```bash
# Disposable child of production at a point in time (does NOT change main)
# Set these from the intended Neon project; do not use example values.
export NEON_PROJECT_ID='<project-id>'
export RECOVERY_POINT_UTC='<YYYY-MM-DDTHH:MM:SSZ>'
export RECOVERY_BRANCH="recover-inspect-$(date -u +%Y%m%dT%H%MZ)"
export DATABASE_NAME='<database-name>'
neonctl branches create \
  --project-id "$NEON_PROJECT_ID" \
  --name "$RECOVERY_BRANCH" \
  --parent "main@$RECOVERY_POINT_UTC"

neonctl connection-string "$RECOVERY_BRANCH" \
  --project-id "$NEON_PROJECT_ID" \
  --database-name "$DATABASE_NAME" --pooled
```

Query the inspect branch, confirm the data looks right, then either:

- Start a [separate app instance](../user/self-hosting.md#restore-into-a-new-empty-database)
  against it for app-level validation, or
- Proceed to Option 2 to restore production in place.

Delete the inspect branch when done.

### Option 2 — Restore production `main` in place (last resort)

This rewrites the production branch timeline. Preserve the bad head under a
name first:

```bash
neonctl branches restore main ^self@2026-07-20T18:00:00Z \
  --project-id "$NEON_PROJECT_ID" \
  --preserve-under-name "main_pre_restore_$(date -u +%Y%m%dT%H%MZ)"
```

Then:

1. Confirm app health on production URL.
2. Confirm Vercel `DATABASE_URL` still targets the same endpoint (restore keeps
   the branch identity; connection strings usually stay valid — still re-check).
3. Keep `main_pre_restore_*` until you are sure you do not need the post-incident
   head; then delete it.
4. File an incident note: time of failure, restore point, who ran the command.

**Do not** run Option 2 from an automated agent session without Mark present.

### Option 3 — Vercel app rollback (code only)

If the database is fine and only the app is broken: Vercel → Deployments →
promote previous production deployment. See [RELEASING.md](../RELEASING.md)
Rollback. That does **not** undo bad SQL or data deletes.

## Pre-event freeze checklist (copy into release notes)

- [ ] `npm run neon:pitr-status` exits 0 (prod history ≥ 7d, paid plan).
- [ ] `npm run neon:restore-drill` exits 0 within the last 14 days; receipt saved.
- [ ] Operator who will be on-call has run the drill once themselves.
- [ ] This runbook bookmarked; Neon org access confirmed for on-call.
- [ ] Know the difference between Option 1 (inspect branch) and Option 2 (restore main).

## Auth notes for agents / CI

| Mechanism | Status check | Restore drill |
|---|---|---|
| `neonctl` after `neon auth` | yes | yes (required) |
| `NEON_API_KEY` (personal/org API key) | yes | drill still wants `neonctl` for branch UX; API is possible but not wrapped here |

Do not commit API keys. Do not print connection strings in CI logs (the drill
redacts to hostname only).

## What “done” means for #90

| Criterion | Owner | How |
|---|---|---|
| PITR status is machine-checkable | code (this PR) | `neon:pitr-status` |
| Restore path is rehearsed on nonprod | code + any operator | `neon:restore-drill` |
| Documented emergency + freeze checklist | code (this PR) | this runbook + RELEASING link |
| Production history ≥ 7 days | **Mark** | Neon upgrade + Instant restore slider |
| Live production restore under incident | **Mark / on-call** | Option 2 above |

Closing #90 fully still needs Mark’s plan upgrade + one green
`neon:pitr-status` after the history window is raised. The code side removes
the “we have no idea how to restore” risk.
