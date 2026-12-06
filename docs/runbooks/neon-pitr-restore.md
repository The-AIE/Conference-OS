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

1. Attempts to create branch `pitr-drill-<UTC>` on **nonprod** at
   `<now−5m>` from the requested named parent.
2. Waits until `current_state=ready`.
3. Fetches a connection string; runs `SELECT 1` if `psql` is installed.
4. Deletes the drill branch (pass `--keep` to inspect).

This proves that branch creation and connection health work; it is not a full
application-data restore. Use `--keep`, then start a separate application
instance as described in the
[self-hosting restore procedure](../user/self-hosting.md#restore-into-a-new-empty-database)
to validate restored application data.

The current script still passes the named parent and timestamp together to
`neonctl branches create`. That CLI form is not a reliable PITR proof. PR #615
tracks the script correction; until that change is merged, use the explicit
parent-id sequence in Option 1 for a timestamped restore drill.

What it **never** does:

- Restore or rewrite the production parent branch.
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

In Neon: mark the configured production branch as **protected** so casual
resets are harder.
Does not replace the history window.

## Emergency restore (production) — human only

Use only during a real incident. Prefer creating a **restore branch for
inspection** before rewriting production.

### Option 1 — Inspect history without rewriting prod (preferred first step)

Choose a UTC recovery point immediately before the damaging event. Use
`date -u` only to display the current UTC time. The Node 22 check below parses
the chosen instant portably on GNU/Linux and macOS, requires canonical UTC,
and rejects a future or out-of-window recovery point (six hours on the
documented Free plan). Install Node.js 22, `neonctl`, and `jq`, run `neonctl
auth`, and obtain the explicit project id, selected named parent, and database
name from your own Neon project. The npm drill above still requires the
maintainers' private inventory.

```bash
set -euo pipefail

# Disposable child of the selected parent at a point in time.
# Set every value from the intended Neon project; do not use example values.
export NEON_PROJECT_ID='<project-id>'
export PARENT_BRANCH_NAME='<selected-parent-branch-name>'
export RECOVERY_POINT_UTC='<YYYY-MM-DDTHH:MM:SSZ>'
export HISTORY_WINDOW_HOURS='6'
export RECOVERY_BRANCH='<new-disposable-child-branch-name>'
export DATABASE_NAME='<database-name>'

: "${NEON_PROJECT_ID:?set the explicit Neon project id}"
: "${PARENT_BRANCH_NAME:?set the selected parent branch name}"
: "${RECOVERY_POINT_UTC:?set a UTC instant before the damaging event}"
: "${HISTORY_WINDOW_HOURS:?set the configured history window in hours}"
: "${RECOVERY_BRANCH:?set the disposable child branch name}"
: "${DATABASE_NAME:?set the database name}"

date -u +%Y-%m-%dT%H:%M:%SZ
node -e '
const [text, hoursText] = process.argv.slice(1);
const canonicalUtc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const recoveryMs = Date.parse(text);
const historyHours = Number(hoursText);
const normalized = Number.isFinite(recoveryMs)
  ? new Date(recoveryMs).toISOString().replace(".000Z", "Z")
  : "";
if (!canonicalUtc.test(text) || normalized !== text) {
  throw new Error("RECOVERY_POINT_UTC must be a real UTC instant in YYYY-MM-DDTHH:MM:SSZ form");
}
if (!Number.isFinite(historyHours) || historyHours <= 0) {
  throw new Error("HISTORY_WINDOW_HOURS must be a positive number");
}
const ageMs = Date.now() - recoveryMs;
if (ageMs < 0) throw new Error("RECOVERY_POINT_UTC must not be in the future");
if (ageMs > historyHours * 60 * 60 * 1000) {
  throw new Error("RECOVERY_POINT_UTC is outside the configured history window");
}
console.log(`Validated recovery point: ${normalized}`);
' "$RECOVERY_POINT_UTC" "$HISTORY_WINDOW_HOURS"

PARENT_BRANCH_JSON="$(neonctl branches get "$PARENT_BRANCH_NAME" \
  --project-id "$NEON_PROJECT_ID" --output json)"
PARENT_BRANCH_ID="$(printf '%s' "$PARENT_BRANCH_JSON" | jq -er \
  --arg expected "$PARENT_BRANCH_NAME" \
  '(.branch // .) | select(.name == $expected) | .id | select(type == "string" and length > 0)')"
: "${PARENT_BRANCH_ID:?selected parent did not resolve to a non-empty id}"

neonctl branches create \
  --project-id "$NEON_PROJECT_ID" \
  --name "$RECOVERY_BRANCH" \
  --parent "$PARENT_BRANCH_ID"

neonctl branches restore "$RECOVERY_BRANCH" \
  "$PARENT_BRANCH_ID@$RECOVERY_POINT_UTC" \
  --project-id "$NEON_PROJECT_ID"

neonctl connection-string "$RECOVERY_BRANCH" \
  --project-id "$NEON_PROJECT_ID" \
  --database-name "$DATABASE_NAME" --pooled
```

Query the inspect branch, confirm the data looks right, then either:

- Start a [separate app instance](../user/self-hosting.md#restore-into-a-new-empty-database)
  against it for app-level validation, or
- Proceed to Option 2 to restore production in place.

Delete the inspect branch when done.

### Option 2 — Restore the selected production parent in place (last resort)

This rewrites the production branch timeline. Preserve the bad head under a
name first:

```bash
export PRESERVE_BRANCH='<preserved-post-incident-branch-name>'
: "${PRESERVE_BRANCH:?set a new branch name for the post-incident head}"
neonctl branches restore "$PARENT_BRANCH_ID" \
  "$PARENT_BRANCH_ID@$RECOVERY_POINT_UTC" \
  --project-id "$NEON_PROJECT_ID" \
  --preserve-under-name "$PRESERVE_BRANCH"
```

Then:

1. Confirm app health on production URL.
2. Confirm Vercel `DATABASE_URL` still targets the same endpoint (restore keeps
   the branch identity; connection strings usually stay valid — still re-check).
3. Keep `$PRESERVE_BRANCH` until you are sure you do not need the post-incident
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
- [ ] Know the difference between Option 1 (inspect branch) and Option 2 (restore the selected parent).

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
