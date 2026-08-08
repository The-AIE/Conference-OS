# Tenant upgrade pipeline (rehearsal + promote scaffolding)

**Issue:** [#1090](https://github.com/mrhinkle/conference-os/issues/1090)  
**Implements:** [#462](https://github.com/mrhinkle/conference-os/issues/462) staged promotion pipeline, [#464](https://github.com/mrhinkle/conference-os/issues/464) version pin surface  
**ADR:** [ADR-001](../adr/001-core-as-versioned-dependency.md) (#1037)  
**Design:** [staged-promotion-pipeline.md](../release-architecture/staged-promotion-pipeline.md), [version-pinning-model.md](../release-architecture/version-pinning-model.md), [migration-safety-checklist.md](../release-architecture/migration-safety-checklist.md)  
**Live patterns:** [pinned-install-promotion.md](./pinned-install-promotion.md), [ata-upgrade.md](./ata-upgrade.md)

This runbook is the operator entry point for the **scaffolding** that turns the
2026-08-06 ATA hand-rehearsal into repeatable commands. It does **not**
auto-promote any install and does **not** write pin branches.

---

## What shipped in #1090

| Capability | Command | Notes |
|---|---|---|
| Preview/production credential resolution | `node scripts/resolve-deployment-database-url.mjs …` | Avoids `vercel env pull` sensitive-empty + CLI deploy branch-override gaps |
| Freeze-window check | `node scripts/check-freeze-window.mjs` | Label `freeze:live-event` (already specified in #462 design) |
| Rehearsal (Preview deploy + log signals) | `node scripts/rehearse-install-upgrade.mjs <install> <sha>` | Wraps ata-upgrade.md §2 |
| Promote interface stub | `node scripts/promote-install.mjs --site … --target … --dry-run` | Plan only; real write stays manual |

Install → Neon map: `config/install-database-map.json`.

---

## 1. Resolve a deployment’s `DATABASE_URL`

`vercel env pull` **cannot** recover `DATABASE_URL` when the variable is typed
Sensitive on Production or Preview (key present, value empty). CLI-triggered
deploys also skip pullable git-branch env overrides. Resolution therefore goes
through **Neon** (`neonctl connection-string`) using the install map + the
deployment’s project/target/git branch.

```bash
# From a deployment id or URL
node scripts/resolve-deployment-database-url.mjs dpl_…
node scripts/resolve-deployment-database-url.mjs https://….vercel.app --host-only

# From project + branch (no deployment yet)
node scripts/resolve-deployment-database-url.mjs \
  --project conference-os-ata --branch ata/upgrade-probe --target preview

# Production pin of an install (operator break-glass / ops only)
node scripts/resolve-deployment-database-url.mjs \
  --project conference-os-ata --target production --allow-protected --host-only

# Export into the current shell (careful: secret on stdout)
eval "$(node scripts/resolve-deployment-database-url.mjs \
  --project conference-os-vercel --target preview --export DATABASE_URL)"
```

Requires: authenticated `neonctl` (`neonctl auth`) and `vercel` CLI for
deployment inspect. Never prints a protected Production URL unless
`--allow-protected` is set (host-only is the default refusal path).

---

## 2. Freeze-window signal

Per [staged-promotion-pipeline.md](../release-architecture/staged-promotion-pipeline.md):

| Mechanism | How |
|---|---|
| **Primary** | GitHub label `freeze:live-event` on any **open** issue |
| **Secondary** | Human ops note (not automated) |
| **Not in v1** | Env flag / calendar integration / hard CI lock |

```bash
node scripts/check-freeze-window.mjs
node scripts/check-freeze-window.mjs --json
# HOTFIX-now only:
node scripts/check-freeze-window.mjs --override --authorizer "mark"
```

| Exit | Meaning |
|---|---|
| 0 | Clear (or overridden with authorizer) |
| 2 | Freeze active — do not promote non-hotfix work |
| 1 | Indeterminate (gh missing / API error) |

Start freeze: add label + announce. End freeze: remove label + announce. No
silent expiry.

---

## 3. Deliberate pin surface vs `/api/status` version

Two different values — do not conflate them:

| Value | What it is | Where |
|---|---|---|
| **Recorded pin** | Operator-chosen core revision the install **should** run | Phase A: `release` tip + `v*` tag. Phase B install: pin branch `<install>/release` (see pinned-install-promotion.md). Optional ops echo: env `CORE_VERSION=vX.Y.Z` (declared pin for scripts only — **not** a deploy controller). |
| **Deployed SHA** (`/api/status` → `version`) | What is **actually** running right now | `VERCEL_GIT_COMMIT_SHA` short form via `resolveStatusVersion()` in `src/lib/status.ts` |

`/api/status`’s `version` field is **explicitly “actual deployed SHA”**, not the
recorded pin. After a promote, operators compare:

1. Pin branch tip / intended `v*` tag (recorded pin)
2. `/api/status` → `version` (deployed short SHA)
3. Vercel Production deployment source SHA

They should align after a clean promote; divergence means a failed deploy, a
hotfix mid-flight, or a pin branch that was not advanced.

---

## 4. Rehearse an upgrade (Preview only)

```bash
# Plan only
node scripts/rehearse-install-upgrade.mjs ata <target-sha> --dry-run

# Live Preview deploy + safety-signal scan
node scripts/rehearse-install-upgrade.mjs ata <target-sha> --name upgrade-probe

# Re-scan an existing deployment
node scripts/rehearse-install-upgrade.mjs ata <target-sha> \
  --logs-only https://….vercel.app
```

What the live path does:

1. Preflights the install’s **preview** Neon host and refuses protected
   Production markers (`matchesProtectedDatabaseHost`).
2. Pushes `target-sha` to a Preview branch (`ata/<name>` for ATA — required by
   the project’s Ignored Build Step).
3. `vercel deploy` on that install’s project (CLI path = webhook outage
   workaround from ata-upgrade.md §2).
4. Scans build logs for:
   - `[database-env-isolation] … not targeting a protected Production host`
   - `[schema]` no destructive SQL / additive or already-matches

**Never** advances `ata/release` / `release`. Cleanup (delete Preview deploy +
Neon clone) remains operator-owned — see ata-upgrade.md §5.

---

## 5. Promote interface stub (no automated write)

```bash
node scripts/promote-install.mjs --site ata --target v0.1.21 --dry-run
node scripts/promote-install.mjs --site ata --target v0.1.21 --dry-run --json
```

Checks freeze, validates the #462 input contract (exact target, dry-run,
authorizer if freeze override), and prints the plan + rollback pin. To actually
promote, follow [pinned-install-promotion.md](./pinned-install-promotion.md)
manually. Automated pin-branch writes are **out of scope** for #1090.

---

## 6. End-to-end operator sequence

1. Pick target SHA/tag that is already an ancestor of `origin/release` (install
   pins never jump ahead of the blessed release line).
2. `node scripts/check-freeze-window.mjs` → must be clear (or HOTFIX-now).
3. `node scripts/rehearse-install-upgrade.mjs <install> <sha>` → safety signals pass.
4. If schema delta: complete [migration-safety-checklist.md](../release-architecture/migration-safety-checklist.md).
5. `node scripts/promote-install.mjs --site <install> --target <tag|sha> --dry-run` → plan OK.
6. **Manual** pin advance per pinned-install-promotion.md.
7. Verify Production READY + `/api/status` version + homepage identity (ATA:
   `npm run seed:org:ata` dry-run if pre-#657 DB).
8. Cleanup rehearsal Preview deploy + Neon branch.

---

## Related

- [ata-upgrade.md](./ata-upgrade.md) — ATA-specific gotchas (Ignored Build Step, identity seed)
- [pinned-install-promotion.md](./pinned-install-promotion.md) — pin branch write procedure
- [staged-promotion-pipeline.md](../release-architecture/staged-promotion-pipeline.md) — stage diagram + interface contract
- [version-pinning-model.md](../release-architecture/version-pinning-model.md) — pin expression and precedence
- [ADR-001](../adr/001-core-as-versioned-dependency.md) — git-tag pin; customer owns install
- Issues: #1090 (scaffolding), #462, #464, #293, #1037
