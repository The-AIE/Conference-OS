# Staged promotion pipeline

**Issue:** #462  
**Epic:** #293  
**Depends on:** [Migration safety checklist](./migration-safety-checklist.md) (#460) for any schema-touching promote  
**Extends:** [RELEASING.md](../RELEASING.md), [ADR-001](../adr/001-core-as-versioned-dependency.md)  
**Does not replace:** security gate, #89 build guards, or automatic upgrades (forbidden)

Design + runbook for promoting a **core release pin** toward a live event site:
**rehearsal → freeze check → promote → verify → rollback**. This is pipeline
design and interface contracts — not a multi-tenant deploy farm.

**Scope note (ADR-001, accepted 2026-08-03):** "Mark" below is the authority
for the canonical ConferenceOS install (Phase A — today's only production
deployment). A future Phase B customer-owned install runs this same pipeline
under that customer's (or their delegated operator's) own authority — not
Mark's. ConferenceOS/Mark's authority stops at which tags get published;
each customer decides when and whether to promote on their own install.

---

## Goals and non-goals

| Goal | Non-goal |
|---|---|
| Deliberate, reversible promotes of an **exact** core version | Auto-latest / tracking `main` on live sites |
| Staging rehearsal before production pin advance | Copying production data into nonprod as a promote step |
| Freeze-aware gating during live events | Full multi-site orchestration in this doc’s implementation |
| Honest map of what Phase A can do today | Pretending per-site pins already exist |

**Never auto-latest:** a live site runs an **operator-chosen** pin (today:
whatever `release` currently deploys; target: exact `vX.Y.Z` tag). Cutting a
release or merging to `main` must not silently mean “every future site
upgrades.”

---

## Environment map (today)

| Stage env | What it is | Database | Notes |
|---|---|---|---|
| **Local** | Developer machine | Local or verified nonprod URL only | `npm run build` does **not** apply schema |
| **Preview / PR** | Vercel Preview deployment per branch | `the nonproduction resource named in the committed install map` | Schema may apply via `scripts/build.mjs` + `migrate deploy` against **nonprod** |
| **Staging (F-44)** | Named Preview / staging behavior (`NEXT_PUBLIC_APP_ENV`) | Same nonprod resource family | Isolated from Production credentials; remaining F-44 gaps: staging-safe payments/SMS, fuller journey coverage |
| **Canonical Production** | Install-map project `conference-os-vercel` from `release`; serves the shop-window demo (operators read the origin from the hosting project) | Canonical Production Neon | Canonical release pin |
| **ATA Production** | Independent install-map project `conference-os-ata`; operators read its origin from the hosting project | Independent install database | Uses its own pin/promotion path |

### Current infrastructure facts operators must remember

1. The canonical project's **Production Branch = `release`** (verified 2026-07-27). Merging to `main` deploys an integration Preview; canonical Production changes only when `release` advances.
2. Install-map and canonical production databases are never migrated during Vercel builds. Eligible nonproduction builds apply pending committed migrations only when the target host is not protected. Missing pending migration alone is logged and does not fail a protected production build. Non-additive drift and destructive SQL still fail. A Preview or Development build pointed at a protected host refuses. Production apply runs through the reviewed `production-migrate` workflow.
3. An event sharing the canonical database cannot be promoted independently.
   `conference-os-ata` is already a separate production install with its own
   deployment and pin path.

---

## Stage diagram

```text
[1. Cut / publish candidate pin]
         │  tag vX.Y.Z (or reviewed, Preview-verified main SHA)
         ▼
[2. Rehearsal]  ──────── abort → fix forward; do not promote
         │  Preview/staging + nonprod DB; migrate + smoke
         ▼
[3. Freeze check] ────── if live + non-hotfix → STOP / defer
         │
         ▼
[4. Migration safety] ── if schema delta: complete #460 checklist
         │
         ▼
[5. Promote]  ────────── advance production pin (see Phase A vs B)
         │
         ▼
[6. Post-promote verify]
         │
         ├── fail → [7. Rollback] (valid only if additive schema rules hold)
         │
         └── pass → done; keep previous pin ready
```

Schema-touching promotes **must** pass [#460](./migration-safety-checklist.md)
before stage 5.

---

## Stage definitions

### 1. Cut / publish candidate pin

| | |
|---|---|
| **Purpose** | Freeze a reviewable, immutable candidate version of core. |
| **Environment** | GitHub monorepo only (no prod deploy required yet). |
| **Entry** | Green `main` (or hotfix branch from current pin); security gate path for tags per RELEASING.md. |
| **Actions** | Record the reviewed, integration-Preview-verified `main` SHA and annotate tag `vX.Y.Z`; GitHub Release via `release.yml` on tag push. The candidate is not Production until `release` advances. |
| **Exit** | Tag (or agreed SHA) exists; notes list schema risk (none / additive / needs-freeze). |
| **Abort** | Failed security gate; unresolved Tier C review; schema claimant conflict. |
| **Rollback** | Delete/ignore bad tag only if never deployed; if already on prod, use stage 7. |

### 2. Rehearsal

| | |
|---|---|
| **Purpose** | Prove migrate + app behavior on a **non-production** database before touching prod. |
| **Environment** | Vercel Preview or staging deployment; DB = `the nonproduction resource named in the committed install map` (or approved nonprod). |
| **Entry** | Candidate pin/SHA built; DATABASE identity check proves **not** Production host. |
| **Actions** | Deploy candidate; confirm build logs (additive gate, `migrate deploy`, zero-drift); smoke critical paths; run any backfill dry-run on nonprod. |
| **Exit** | READY preview; smokes pass; schema checklist draft filled if migrations present. |
| **Abort** | Non-additive diff; migrate failure; smoke fail; identity check points at prod. |
| **Rollback** | Redeploy previous preview SHA; nonprod data may be reset only on verified nonprod (never prod). |

**Impossible today (gap):** true “staging prod clone” with production-scale data is not guaranteed; nonprod is isolated and may lack prod-shaped volume. Load/scale gates (#452) are separate.

### 3. Freeze check

| | |
|---|---|
| **Purpose** | Prevent non-hotfix promotes while a live event needs stability. |
| **Environment** | Process / ops signal (not yet a hard CI lock — see Freeze signal). |
| **Entry** | Rehearsal passed; operator considering prod promote. |
| **Actions** | Check freeze signal + event calendar. Classify change: **HOTFIX-now** vs **next-release** (mercury-fixes triage). |
| **Exit** | Explicit go (no freeze, or hotfix authorized) or explicit stop. |
| **Abort** | Freeze active and change is not an additive hotfix authorized by Mark. |
| **Rollback** | N/A (no deploy yet). |

### 4. Migration safety gate

| | |
|---|---|
| **Purpose** | Enforce [#460](./migration-safety-checklist.md) when `prisma/**` changes. |
| **Environment** | Same as promote target’s **rehearsal** evidence + authorizer record. |
| **Entry** | Schema delta in candidate **or** pending migrations not yet on prod. |
| **Actions** | Complete checklist: additive classification, drift preview, backfill plan, authorizer, rollback pre-identification. |
| **Exit** | Checklist complete and attached to PR/ops note. |
| **Abort** | Non-additive without Mark plan; freeze + non-hotfix; missing rehearsal. |

If **no** schema delta, record “schema: none” and continue.

### 5. Promote

| | |
|---|---|
| **Purpose** | Advance the **production pin** to the candidate. |
| **Environment** | Production Vercel project + Production Neon. |

#### Phase A (current — single live deployment)

| | |
|---|---|
| **What “promote” means** | Fast-forward `release` to the reviewed, integration-verified candidate SHA and push it. Vercel's Production Branch is `release`; merging to `main` alone is not a promote. |
| **Entry** | Stages 2–4 passed; Mark authorization if freeze/non-additive. |
| **Exit** | Production deployment READY for that SHA; migrate deploy + app healthy. |
| **Abort before apply** | Cancel deploy / revert merge before build completes migrate (if still possible). |
| **Abort after apply** | Stage 7. |

**Impossible today:** promote version X to “Event A” while Event B stays on version Y — one deploy, one DB.

#### Phase B (future — N ≥ 2 independent installs)

| | |
|---|---|
| **What “promote” means** | Per-site pin advance to exact tag `vX.Y.Z` (ADR-001): site-specific Vercel project or `release/<site>` ref tracks the tag; **that** site’s DB runs migrations. Other sites unchanged. |
| **Requires** | Second deploy target, second DB, pin inventory (#464), promote tool using interface below. |

### 6. Post-promote verify

| | |
|---|---|
| **Purpose** | Detect broken registration/checkout/organizer paths before trusting the pin. |
| **Environment** | Production URL; read-mostly checks preferred during freeze. |
| **Entry** | Deploy READY. |
| **Actions** | Build-log schema verify; critical path smoke; error/monitor scan (see #460 post-deploy). |
| **Exit** | Operator signs off; previous pin retained for rollback. |
| **Abort** | Any critical-path fail → stage 7 immediately. |

### 7. Rollback

| | |
|---|---|
| **Purpose** | Restore last known good **code pin** without hand-editing prod data. |
| **Environment** | Production. |
| **Valid actions** | (1) Vercel promote previous production deployment; (2) re-point pin/tag/`release` to previous version when additive rules hold. |
| **Entry** | Verify stage failed or incident declared. |
| **Exit** | Previous code serving; DB still has additive objects (expected). |
| **Abort / escalate** | If a **non-additive** migration already applied → code rollback may be unsafe; Mark + PITR / forward-fix incident path (#460 tree). |

---

## Freeze-window signal

Pick **one simple mechanism** operators and mercury-fixes can observe. Recommended default:

| Mechanism | How |
|---|---|
| **Primary (recommended)** | GitHub issue label on a standing ops issue or the live event issue: `freeze:live-event` |
| **Secondary** | Short note on the standing ops issue or event runbook with start/end UTC (human-visible; not automated) |
| **Not yet** | Env flag in production that blocks deploys (would need Vercel/CI wiring — future #465) |

### How to observe

```bash
# Before promote or when triaging HOTFIX-now vs next-release:
gh issue list -R The-AIE/conference-os --label freeze:live-event --state open

# Scaffolding wrapper (#1090) — same signal, exit codes for scripts:
node scripts/check-freeze-window.mjs
node scripts/check-freeze-window.mjs --json
```

| Observer | Behavior when signal present |
|---|---|
| Operators | No `main`→prod / `release` promote except authorized hotfixes |
| mercury-fixes | Default triage → **next-release** unless customer-impacting live break → **HOTFIX-now** + additive-only schema |
| Agents | Do not merge schema or release-promote work without Mark override |

Start freeze: add label + announce. End freeze: remove label + announce. No silent expiry.

---

## Interface contract: future promote tool

Design-only. Optional stub later; do not block this design on implementation.

### Inputs

| Input | Type | Required | Description |
|---|---|---|---|
| `site` | string | yes | Deploy target id (`production` in Phase A; site slug in Phase B) |
| `targetVersion` | string | yes | Exact semver tag `vX.Y.Z` (never `latest`, never branch name alone) |
| `dryRun` | boolean | yes | If true: print plan, run checks, **no** pin advance / no prod migrate |
| `schemaChecklistPath` | string | if schema | Path or URL to completed #460 checklist evidence |
| `freezeOverride` | boolean | no | Requires human authorizer id; only for HOTFIX-now |
| `authorizer` | string | if freeze/schema non-additive | Who approved |

### Outputs

| Output | Description |
|---|---|
| `plan` | Ordered steps that would run (rehearsal ref, migrate expectation, pin move) |
| `rehearsalResult` | Preview URL, deploy SHA, migrate log summary, smoke pass/fail |
| `freezeState` | `clear` / `active` / `overridden` |
| `promoteResult` | `skipped` (dry-run) / `advanced` / `failed` with previous pin retained |
| `rollbackPin` | Exact previous tag/SHA to re-pin on failure |

### Invariants

1. `targetVersion` must resolve to an immutable git tag (or refuse).  
2. `dryRun=true` never mutates production pin or production schema.  
3. Schema delta without checklist → refuse.  
4. Freeze active without `freezeOverride` + authorizer → refuse.  
5. Phase A: `site` other than the single production target → refuse with “Phase B required.”

### CLI sketch (non-normative)

```text
cos promote --site production --target v0.4.2 --dry-run
cos promote --site production --target v0.4.2 --checklist ./notes/460.md
```

**Scaffolding stub (#1090):** `scripts/promote-install.mjs` implements this
input/output contract as a **dry-run-only** plan printer. It checks the freeze
label, refuses floating targets (`latest` / ranges), and never advances a pin
branch. Real pin writes stay manual per
[pinned-install-promotion.md](../runbooks/pinned-install-promotion.md).
Related: rehearsal `scripts/rehearse-install-upgrade.mjs`, credential
resolution `scripts/resolve-deployment-database-url.mjs`, operator runbook
[tenant-upgrade-pipeline.md](../runbooks/tenant-upgrade-pipeline.md).

Workflow inputs (GitHub Actions `workflow_dispatch`) should mirror the same fields.

---

## Gaps: designed pipeline vs current infrastructure

Be honest with operators. Closing these is **not** required to use the Phase A path safely, but each gap limits how close we are to the full #293 vision.

| Designed capability | Today | What would have to change |
|---|---|---|
| Rehearsal on isolated DB | **Partial** — Preview/nonprod exists (F-44 / #88); not a prod data clone | Optional anonymized refresh job; still never promote by copying prod → nonprod as the release mechanism |
| Freeze blocks non-hotfix promotes automatically | **Process only** — label/runbook; `release` can still advance while a freeze is active | CI check on freeze label before allowing `release` promotion (#465) |
| Promote = advance pin without shipping all of `main` | **Partial** — `release` is the deliberate Production pin, but a normal fast-forward includes every earlier `main` commit | Enforce FF-only release cuts and use the hotfix-from-tag path when unfinished `main` work must not ship |
| Per-site promote / pin | **Impossible** — one Vercel prod, one Neon prod, all events share code+schema | Phase B: second project + DB; pin inventory (#464); promote tool |
| Automatic down-migration rollback | **Impossible** by Prisma model | Keep additive-only; expand/contract; PITR for disasters |
| Guaranteed migrate history on every env | **Mostly** — #89 reconciled prod; always ship migrations with schema | Keep forbidding schema-without-migration; never reintroduce `db push` |
| Staging payments/SMS parity | **Incomplete** (F-44 remaining) | Test Stripe/Twilio (or documented mocks) on nonprod |
| Multi-version schema in one DB | **Rejected** (ADR-001) | Do not build; pins are per install/DB |

---

## Phase A operator quick path (minimum viable promote)

When you must ship now on the current single-prod setup:

1. Classify HOTFIX-now vs next-release.  
2. If schema: run [#460 checklist](./migration-safety-checklist.md); additive only under freeze.  
3. Rehearse on Preview + nonprod; read migrate logs.  
4. Check `freeze:live-event` (or equivalent).  
5. Fast-forward `release` only to the reviewed candidate. During a freeze or
   when unfinished `main` work must not ship, use the hotfix-from-tag discipline
   from RELEASING.md.
6. Verify prod READY + critical paths.  
7. On failure: previous Vercel deployment if schema stayed additive; else escalate.

---

## Related

- [Migration safety checklist](./migration-safety-checklist.md) (#460)  
- [Neon schema rehearsal (CI)](./neon-rehearsal.md) (#585) — COW branch migrate + vitest on schema PRs  
- [RELEASING.md](../RELEASING.md) — cut, hotfix, freeze, rollback  
- [ADR-001](../adr/001-core-as-versioned-dependency.md) — pin model; Phase A/B/C  
- [DEPLOYMENT.md](../DEPLOYMENT.md) — Vercel/Neon identity  
- Issues: #293 (epic), #455 (ADR), #464 (pin inventory), #465 (gates), #466 (reference impl), #585, #89, #90, F-44
