# Runbook: Neon PITR backups + restore drill (#90)

Audience: Mark (or an on-call operator) before a live event, and any agent
verifying backup readiness. ConferenceOS production data lives on Neon Postgres;
there is no separate application-level backup. Recovery is **Neon instant
restore** (point-in-time history + branch restore).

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
example-valued map does not identify a live database. The emergency inspection
block below explicitly refuses an `example-` project id.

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

1. Resolves the selected named parent (nonprod `main` by default) to its immutable
   id and creates `pitr-drill-<UTC>` at that parent head.
2. Proves the returned child identity and parent, waits for branch readiness and
   completed create/compute operations, then runs `branches restore` on only that
   child using the resolved parent id and `<now−5m>`. Waits for a new completed
   operation, `current_state=ready`, and the requested `parent_timestamp`.
3. Fetches a connection string; runs `SELECT 1` if `psql` is installed.
4. Deletes the proven child on failure, including with `--keep`. After successful
   verification, deletes it unless `--keep` was passed. Ambiguous creation output
   never authorizes restore or deletion; manually reconcile it before retrying.

What it **never** does:

- Restore or rewrite production `main`.
- Touch Vercel env vars.
- Run against the production project id without `--allow-prod-branch` (and that flag
  still only creates and restores a proven disposable **child** branch).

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

Run from the repository root with Node.js and neonctl 2.22.0. The subshell keeps
fail-fast settings and failures out of the operator shell. A private receipt file
is announced after the required private map check and survives the subshell for
cleanup/review. Set `CONFERENCEOS_DATABASE_IDENTIFIERS` privately before pasting;
its value is never printed. `RESTORE_POINT` must include seconds and an explicit
`Z` or `±HH:MM` timezone, with optional three-digit milliseconds, and be at least
one minute in the past. The exact accepted string is passed to restore and its
instant (including milliseconds) is verified. Date-only and timezone-less values
are refused before create. `--minutes-ago` remains the normal drill clock.

```bash
(
set -euo pipefail
# NEON_PROJECT_ID = canonical neon.production.projectId from the runtime map.
: "${NEON_PROJECT_ID:?set NEON_PROJECT_ID to the canonical production project id}"
case "$NEON_PROJECT_ID" in
  example-*) echo "refusing example- project sentinel" >&2; exit 1 ;;
esac
: "${CONFERENCEOS_DATABASE_IDENTIFIERS:?set the private runtime identifier map before running recovery}"
export CONFERENCEOS_DATABASE_IDENTIFIERS NEON_PROJECT_ID
export RESTORE_POINT="2026-07-20T18:00:00Z" # replace with the intended incident time
RECOVERY_RECEIPT="$(mktemp ./neon-recovery.XXXXXX)"
export RECOVERY_RECEIPT
echo "Recovery receipt (private; retain even on failure): $RECOVERY_RECEIPT"
node --input-type=module <<'NODE'
import { writeFileSync } from "node:fs";
import { runDrill, renderReceipt, renderFailureReceipt, safeErrorText } from "./scripts/neon-restore-drill.mjs";
const now = new Date();
try {
  const receipt = await runDrill({
    projectId: process.env.NEON_PROJECT_ID, parent: "main", restorePoint: process.env.RESTORE_POINT,
    allowProdBranch: true, keep: true, skipConnect: true,
  }, { now });
  writeFileSync(process.env.RECOVERY_RECEIPT, renderReceipt(receipt), { mode: 0o600 });
  console.log("Disposable child restored and verified; read the private receipt for its id.");
} catch (error) {
  if (error.receipt) writeFileSync(process.env.RECOVERY_RECEIPT, renderFailureReceipt(error.receipt), { mode: 0o600 });
  console.error(safeErrorText(error.message));
  process.exitCode = 1;
}
NODE
)
```

This uses the same two-stage child-only flow as the drill. It never prints a
connection string. After success, read `branchId` and `projectId` from the private
receipt; fetch the child's connection string privately with `neonctl
connection-string <branchId> --project-id <projectId> --database-name neondb
--pooled`. Never probe or promote a child from a failed run.

On failure after a proven create, cleanup automatically deletes that immutable
child id, even with `keep: true`. A parsed create id is recorded before identity
assertions. If those assertions fail, a fresh read by that id must prove the
expected child name and selected parent before cleanup can delete it. Otherwise,
`cleanup-refused` records the refusal: the returned id is for reconciliation, not
permission to delete. If full receipt rendering fails, the failure receipt retains
only the returned `branchId` and cleanup outcome; use the privately configured
project id. If the
receipt says `delete-failed`, retry
`neonctl branches delete <branchId> --project-id <projectId>` using that receipt.
If create returned ambiguous output or timed out before an identity was proven,
no automatic restore/delete is safe: inspect the project's branches and reconcile
the attempted `pitr-drill-<UTC>` child with the operator before retrying. Do not
substitute a parent name or project default for an unknown child id.

**Why the explicit parent id:** neonctl 2.22.0 supports `^parent@<timestamp>`:
[`utils/point_in_time.js`](https://github.com/neondatabase/neonctl/blob/v2.22.0/src/utils/point_in_time.ts)
reads the target child's `parent_id`; its `branches` tests cover this source.
We retain `<resolved-parent-id>@<timestamp>` because named-parent/project validation
still requires the lookup, and an explicit id keeps the selected source fixed
without another target lookup. Create uses only that id at head; restore alone
applies the timestamp. A non-default-parent fake-execution regression pins both
commands. Neither command can fall back to the project default parent.

Readiness polls the child's branch state with bounded checks, then lists up to
1,000 project operations once per phase when the branch is ready (and the restored
timestamp matches). It filters to the exact child id before validating operations;
unrelated and unscoped rows are ignored, even on a saturated page. Missing child
operations, pending operations, or no new operation after restore are retried within
the same bounded checks. Duplicate child operation ids and malformed child rows
fail immediately. Child operations with failed/error status always fail; skipped
or cancelled operations are accepted only for known compute lifecycle actions
(start_compute, suspend_compute, restart_compute). A skipped or cancelled create,
restore, or unknown action fails. Pre-restore ready state alone never proves
recovery: the requested parent_timestamp and new completed child operations must
both be confirmed before probing or retention. If operations are still pending,
operation listings repeat only while branch state and timestamp are ready. Missing
proof times out and requires operator reconciliation; it never authorizes a probe
or retention of an unverified child.
JSON output preserves the full API objects; the CLI table column lists do not
limit fields returned by `--output json`.

Query the inspect branch, confirm the data looks right, then either:

- Point a **temporary** Vercel Preview at it for app-level validation, or
- Proceed to Option 2 to restore production in place.

Delete the inspect branch when done.

### Option 2 — Restore production `main` in place (last resort)

This rewrites the production branch timeline. Preserve the bad head under a
name first:

```bash
neonctl branches restore main "^self@2026-07-20T18:00:00Z" \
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
omits connection strings and hostnames from the receipt).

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
