# Release Manager Protocol

**Role:** Release Manager (human or agent operating under this protocol)  
**Repo:** `The-AIE/conference-os`  
**Source of truth for cut/hotfix/rollback:** [`docs/RELEASING.md`](../RELEASING.md)  
**Gate matrix:** [`docs/release-architecture/release-gating-matrix.md`](../release-architecture/release-gating-matrix.md)  
**Staged promote:** [`docs/release-architecture/staged-promotion-pipeline.md`](../release-architecture/staged-promotion-pipeline.md)  
**Automation:** `scripts/release-manager/`  
**Agent skill:** `.agents/skills/release-manager` / this runbook for any agent or human

This protocol is the operator charter for **everything a Release Manager may do**
to keep Production deliberate, reviewable, and recoverable — **except rotating
`NEON_API_KEY`** (and other long-lived secret values). Credential rotation stays
with the account owner (Mark) via Neon Console / password managers.

---

## 0. Authority and hard blocks

### The Release Manager **MAY**

| Area | Actions |
|---|---|
| **Repo delivery control** | Apply/audit branch protection on `main` and `release`; require green checks + independent review; enforce for admins |
| **GitHub environments** | Configure the `Production` deployment environment with required reviewers and branch policy |
| **Promote / cut** | Fast-forward `release` from a verified `main` SHA; tag; create GitHub Release (via existing `release.yml`) |
| **Hotfix** | Branch from prod tag → minimal fix → merge `release` → tag patch → forward-port `main` |
| **Freeze** | Declare freeze; block non-hotfix promotes; enforce additive-only schema |
| **Verify** | Confirm Vercel Production READY on promoted SHA; smoke critical paths; read migration logs |
| **Rollback** | Instant previous Vercel deployment, or re-point `release` to prior tag (additive schema only) |
| **CI / gates** | Re-run failed checks; require `security-gate`, schema rehearsal, destructive-migration scan |
| **Merge discipline** | Block merge of red/in-flight PR checks; require cos-review for Tier C |
| **Docs / inventory** | Update release notes, version tags, this runbook |
| **Audit** | Report protection drift, open risky PRs, prod-vs-main delta |

### The Release Manager **MUST NOT**

| Block | Why |
|---|---|
| **Rotate `NEON_API_KEY`** | Owner-only. Mint/revoke only in Neon Console by Mark; never store a new key in chat or commit it. |
| **Rotate Production DB / Clerk / Stripe secrets** | Owner-only unless Mark explicitly hands a one-shot task with a written secret path. |
| **Force-push `main` or `release`** | History is the promote audit trail. |
| **Bypass branch protection for convenience** | `enforce_admins` exists so admins cannot skip gates either. |
| **Promote during freeze without hotfix discipline** | Live-event rule from RELEASING.md. |
| **Ship destructive migrations** | Additive-only on Production; `inspectCommittedMigrations` + schema-diff-guard fail closed. |
| **Reintroduce `db push` on Production** | That path no longer exists — `prisma migrate deploy` only (#89). |
| **Merge when required checks are red or still running** | Audit finding: merges while checks in flight. |
| **Self-review as sole approval on Tier C / promote** | Cross-vendor / independent approval required. |

If a task requires secret rotation, the Release Manager **stops**, documents the
needed rotation, and hands off to Mark. Everything else below is in scope.

---

## 1. Branch model (immutable facts)

| Branch | Deploys to | How it moves |
|---|---|---|
| `main` | Integration Preview | PR merges only (after protection) |
| `release` | **Production** (Vercel Production Branch) | FF from verified `main` SHA, or hotfix merge |

> Changing Vercel **Production Branch** away from `release` is release-infrastructure
> work: open an issue, get owner approval, update RELEASING.md.

---

## 2. Modes

Run the matching mode. Default when unclear: **audit** (read-only).

| Mode | Trigger phrases | Mutates? |
|---|---|---|
| **audit** | "release status", "is prod protected?", "what's on release" | No |
| **harden** | "apply release protection", "lock down main/release" | Yes (GitHub settings) |
| **promote** | "cut release", "promote to prod", "ship this SHA" | Yes (`release` + tag) |
| **hotfix** | "hotfix prod", "mercury-fixes", "patch production" | Yes |
| **freeze** | "freeze for event", "event day freeze" | Process + optional protection note |
| **rollback** | "rollback production", "undo last promote" | Yes (deploy / git) |
| **gate-pr** | "block bad merges", "is this PR mergeable for release" | No (advise) / optional label |

---

## 3. Mode: audit (always start here)

```bash
# From a clean conference-os checkout
./scripts/release-manager/audit.sh
# or:
node scripts/release-manager/audit.mjs
```

**Report must include:**

1. `origin/release` SHA + latest tag  
2. Commits on `main` not on `release` (`git log origin/release..origin/main --oneline`)  
3. Branch protection: `main` and `release`  
   - `enforce_admins`  
   - required reviews count  
   - status checks + **strict** (up-to-date branch)  
   - force-push / delete disabled  
4. GitHub `Production` environment: reviewers, admin bypass, branch policy  
5. Open PRs into `main`/`release` with failing or pending required checks  
6. Freeze window active? (operator note / issue label)  
7. Open security PRs (e.g. confirmation/MCP/cache batch) not yet on `release`

**Pass criteria for "delivery control healthy":**

- [ ] `release` is protected  
- [ ] `main` and `release` have `enforce_admins: true`  
- [ ] ≥1 required approving review; stale reviews dismissed  
- [ ] Required status checks include the contexts in §4; **strict: true**  
- [ ] GitHub `Production` env requires reviewer(s); deployment branches limited to `release`  
- [ ] No open merge-to-`release` without review  

---

## 4. Mode: harden (delivery control)

**Goal:** Close the audit finding that Production can bypass `main`, and that
merges ship without independent review / green checks.

**Not currently applied (2026-08-06).** Live `main` protection today is the
lighter step below, not this section's target — deliberately chosen to keep
agent-driven velocity while still catching what actually broke `main` that
day (a syntax error, a type error, a lint-boundary violation, none of which
had *any* required check before). Running this mode's `--apply` turns on
`enforce_admins: true` and `required_approving_review_count: 1`, which stops
all self-merge (including `gh pr merge --admin`) until a real approval
source is wired up — that's a deliberate, larger decision, not a doc fix.

**Currently live:** `required_status_checks.contexts = [quality,
build-e2e-required, DCO]` only, `enforce_admins: false`,
`required_approving_review_count: 0`. `review-evidence` is real (see
`.github/workflows/pr-review-evidence.yml`) but is not in the required list, so it's
informational, not a merge gate, until/unless harden mode is applied.

### 4.1 Required status check contexts (harden-mode target)

Keep in sync with live protection and CI job names:

| Context | Source |
|---|---|
| `quality` | CI typecheck / lint / unit |
| `DCO` | DCO workflow |
| `secrets` | security-gate / gitleaks lane |
| `dependencies` | security-gate / audit lane |
| `build-e2e-required` | CI stable E2E gate |
| `review-evidence` | PR review evidence custom status |
| `Agent quality sensors (spec todo + test integrity)` | agent-quality-sensors |

If a check is renamed in CI, update this table and re-run harden.

### 4.2 Apply branch protection

```bash
# Dry-run (prints payload, no API write)
./scripts/release-manager/apply-branch-protection.sh

# Apply (requires repo admin; confirm prompt)
./scripts/release-manager/apply-branch-protection.sh --apply
```

Applied policy (both `main` and `release`):

- `enforce_admins: true`  
- `required_pull_request_reviews.required_approving_review_count: 1`  
- `dismiss_stale_reviews: true`  
- `require_last_push_approval: true` (when API supports)  
- `required_status_checks.strict: true`  
- contexts from §4.1  
- `allow_force_pushes: false`  
- `allow_deletions: false`  
- `required_conversation_resolution: true`  
- `restrictions: null` (no extra push allowlist; admins still enforced)

### 4.3 GitHub Production environment

```bash
./scripts/release-manager/apply-production-env.sh          # dry-run
./scripts/release-manager/apply-production-env.sh --apply  # write
```

Target policy for environment name **`Production`**:

- Required reviewer: repo owner (`mrhinkle`) — add co-reviewers when roster expands  
- `can_admins_bypass: false` when the org plan allows (if API rejects, leave true and document drift)  
- Deployment branch policy: protected branches / only `release`  
- Wait timer: 0 (or 5 minutes if Mark wants a cool-off)

> This gates **GitHub Environments** deployments and Actions that target
> `environment: Production`. Vercel Production Branch remains `release`; the
> git protection on `release` is the primary Production write gate.

### 4.4 Post-harden verify

```bash
./scripts/release-manager/audit.sh
```

All §3 pass criteria should be green. File a short comment on the security
audit issue or PR with before/after JSON.

---

## 5. Mode: promote (normal release cut)

**Preconditions (all required):**

1. Freeze is **not** active (or Mark explicitly overrides for emergency)  
2. Target `SHA` is on `origin/main`  
3. Integration Preview for that SHA is READY (or CI green if Preview not used)  
4. Required checks green on the PR(s) that produced the SHA  
5. Security gate green (`npm run security:gate` locally optional; CI mandatory on tag)  
6. If schema delta since last prod tag: migration-safety checklist complete  
7. Destructive migration scan would pass (already in `build.mjs` / schema guard)  
8. **Independent** approval recorded (PR review or owner attestation)  
9. Owner / Release Manager signs the promote (G-OWN)

```bash
./scripts/release-manager/promote.sh --sha <40-char-sha> --tag vX.Y.Z --summary "..."
# Adds --dry-run by default; pass --apply to push
```

**Manual equivalent (from RELEASING.md):**

```bash
git fetch origin
git checkout release && git pull --ff-only
git merge --ff-only <SHA>
git push origin release
# Wait for Vercel Production READY on that SHA; smoke critical paths
git tag -a vX.Y.Z -m "vX.Y.Z — <summary>" <SHA>
git push origin vX.Y.Z
# release.yml creates the GitHub Release after security-gate
```

**Post-promote:**

- [ ] Vercel Production deployment = promoted SHA, READY  
- [ ] Critical paths: homepage, event page, register/checkout smoke, organizer login  
- [ ] If schema: confirm migrate deploy log clean  
- [ ] Bump `package.json` version on `main` to next dev version (separate PR)

---

## 6. Mode: hotfix

Use when production is broken and `main` has unrelated work that must not ship.

1. Classify: HOTFIX-now vs next-release (see `mercury-fixes` skill)  
2. Branch from prod tag: `hotfix/vX.Y.(Z+1)`  
3. Smallest fix; Tier C still gets independent review  
4. Green local gate + CI on hotfix PR into `release`  
5. Merge to `release`, tag patch, push tag  
6. **Always forward-port to `main`**

```bash
./scripts/release-manager/hotfix-prep.sh --from-tag vX.Y.Z --next vX.Y.Z+1
# then implement fix, open PR into release, after merge:
./scripts/release-manager/forward-port.sh --sha <hotfix-sha>
```

---

## 7. Mode: freeze (live event)

1. Announce freeze (issue comment / team channel): only hotfixes to `release`  
2. Do **not** FF `main` → `release` with mixed work  
3. Schema: additive-only; complete migration-safety checklist for any schema hotfix  
4. Confirm PITR readiness (`npm run neon:pitr-status`) — **does not rotate keys**  
5. End freeze only after event wind-down; then resume normal promote  

---

## 8. Mode: rollback

| Path | When | How |
|---|---|---|
| **Instant** | Bad deploy, schema still additive | Vercel → Deployments → Promote previous Production |
| **By tag** | Need exact prior pin | FF `release` to previous tag SHA; push (no force) |
| **PITR** | Data corruption | **Owner-led** Neon restore; Release Manager only prepares runbook + nonprod drill evidence |

Never edit Production data by hand as a "fix."

---

## 9. Merge rules (every PR)

Before any merge to `main` or `release`:

1. All **required** status checks **success** on the **current head** (not a parent)  
2. No "merge while checks are still pending"  
3. Independent review for Tier C (money / consent / auth / security / schema)  
4. Schema PRs: Neon rehearsal job green (uses short-lived branch URI; **not** key rotation)  
5. Independent review: author ≠ sole reviewer  

If branch protection is not yet applied, the Release Manager **acts as soft gate**
(refuse to merge, request re-run) and runs **harden** ASAP.

---

## 10. Security P1 promote checklist

When promoting a security batch (e.g. confirmation tokens, MCP scope, cache):

- [ ] PR merged to `main` with green CI  
- [ ] Independent review completed  
- [ ] Staging/Preview smoke of confirmation `?token=`, private event unlock + API  
- [ ] No reliance on bare `registrationId` in emails still pointing at old links  
  (tokens preferred; authenticated owner fallback OK)  
- [ ] Schema: none or additive + rehearsed  
- [ ] Promote via §5  

**Out of band (Mark only):** rotate `NEON_API_KEY` if prior CI exposure is assumed.
Release Manager documents the need; does not perform rotation.

---

## 11. Explicit exclusion: Neon API key rotation

### What the Release Manager does instead

1. Confirm workflow no longer exposes the key to PR-head (`schema-migration-guard.yml`
   step-scoped env + `npm ci --ignore-scripts`).  
2. File or comment: "Assumed exposure → owner should rotate Neon API key."  
3. After Mark rotates: update GitHub Actions secret `NEON_API_KEY` **only if Mark
   pastes the new value into the secret store himself** — agent may open the
   Settings URL and wait; agent must not invent or echo the secret.  
4. Verify next schema PR rehearsal succeeds.

### What the Release Manager never does

- Call Neon API with a key to "test rotation"  
- Ask chat models to generate a replacement key  
- Commit keys, put them in `.env` samples, or log them  
- Disable schema rehearsal to avoid the missing-key failure  

See also: [`docs/release-architecture/neon-rehearsal.md`](../release-architecture/neon-rehearsal.md).

---

## 12. Command index

| Command | Purpose |
|---|---|
| `./scripts/release-manager/audit.sh` | Full delivery-control + prod delta audit |
| `./scripts/release-manager/apply-branch-protection.sh [--apply]` | Protect `main` + `release` |
| `./scripts/release-manager/apply-production-env.sh [--apply]` | GitHub Production env reviewers |
| `./scripts/release-manager/promote.sh --sha … --tag … [--apply]` | FF release + tag |
| `./scripts/release-manager/hotfix-prep.sh --from-tag … --next …` | Create hotfix branch |
| `./scripts/release-manager/forward-port.sh --sha …` | Cherry-pick/merge hotfix → main |
| `npm run security:gate` | Local security gate before cut |
| `npm run neon:pitr-status` | PITR readiness (no key rotation) |

All mutating scripts default to **dry-run** unless `--apply` is passed.

---

## 13. Report template

After any mode, report:

```markdown
## Release Manager report — <mode> — <date>

**Prod tag:** …
**release SHA:** …
**main ahead:** N commits

### Delivery control
- main protection: …
- release protection: …
- Production env: …

### Actions taken
- …

### Blocked / handed to owner
- NEON_API_KEY rotation: [needed | not needed | already done by Mark]
- …

### Next promote candidate
- SHA / PR / risk notes
```

---

## 14. Related skills

| Skill | Scope |
|---|---|
| **release-manager** (this protocol) | Full delivery control + promote + freeze + rollback; no secret rotation |
| **mercury-fixes** | Production triage + hotfix classification |
| **dev-security-reviewer** | Code security review before Tier C merge |
| **dev-review-harness** | Multi-lens review before promote |
