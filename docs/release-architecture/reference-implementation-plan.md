# Reference implementation plan: pin + deliberate upgrade (one live site)

| Field | Value |
|---|---|
| **Issue** | [#466](https://github.com/The-AIE/conference-os/issues/466) |
| **Parent epic** | [#293](https://github.com/The-AIE/conference-os/issues/293) |
| **Status** | Plan (docs only — execution is a later, gated run) |
| **Depends on** | ADR-001 accepted; [version-pinning-model.md](./version-pinning-model.md); [release-gating-matrix.md](./release-gating-matrix.md); versioning (#458); migration checklist (#460); staged promote (#462); boundary inventory (#456) as available |
| **Does not replace** | mercury-fixes; [`docs/RELEASING.md`](../RELEASING.md) |

---

## 1. Goal

Prove epic #293 on **one** consumer path end to end:

> **Pin** an exact core version → **run** production on that pin → **stage** an
> upgrade → **promote** or **roll back** deliberately.

This is a **proving run**, not a multi-site rollout. Prefer the current production
ConferenceOS deployment as the first “site” (Phase A git-tag pin per ADR-001).
Do **not** require package extraction or a second Vercel project for the proof.

---

## 2. Preconditions (do not start until checked)

| # | Precondition | Evidence |
|---|---|---|
| P1 | Packaging ADR (#455 / ADR-001) accepted or explicitly approved for Phase A proof | ADR status → Accepted, or owner written OK for Phase A-only proof |
| P2 | Pin model defined | [version-pinning-model.md](./version-pinning-model.md) merged |
| P3 | Gating matrix defined | [release-gating-matrix.md](./release-gating-matrix.md) merged |
| P4 | Versioning / changelog scheme documented (#458) | Valid pin strings + upgrade-risk labels known |
| P5 | Migration safety checklist exists (#460) | Checklist file path recorded on promote task |
| P6 | Staged promote runbook exists (#462) | Rehearsal → promote → rollback steps agreed |
| P7 | Core boundary inventory exists or waived for Phase A (#456) | Phase A proof may proceed on “whole monorepo = core”; note waiver |
| P8 | Nonprod identity verified | Preview/Development use `the nonproduction resource named in the committed install map`; never Production URL |
| P9 | No live-event freeze **or** proof limited to freeze-safe paths only | Calendar check; if freeze active, only hotfix/rollback drills on prod |
| P10 | Security gate green path understood | `npm run security:gate` + `security-gate.yml` |

If a precondition is missing, **stop** and file or finish that sibling — do not
improvise a second pin mechanism.

---

## 3. Reference consumer

### 3.1 Chosen consumer (Phase A)

| Field | Value |
|---|---|
| **Site name** | `conference-os` (canonical production) |
| **Vercel project** | `conference-os-vercel` (team slug is not stored in this file) |
| **Production domain** | the public origin that project serves; not stored here |
| **Production DB** | Neon production endpoint from the committed install map (see `docs/DEPLOYMENT.md`). A missing or example-valued map does not identify it. |
| **Nonprod** | Vercel Preview plus the nonproduction Neon resource named in the runtime map |
| **Pin unit** | Exact git tag `vX.Y.Z` |
| **Events on site** | All `Event` rows share this pin (global pin) |

### 3.2 Explicit non-consumers for this proof

- Second org install / second Vercel project (Phase B) — follow-up after proof
- npm package consumer / workspace shell (Phase C) — out of scope
- Per-event engine version inside one process — rejected by ADR-001

---

## 4. Happy path (sequenced)

Record every step on a single GitHub issue or checklist comment (the **promote
task**). Include `fromTag`, `toTag`, SHAs, deployment URLs, and gate evidence.

### Step 0 — Claim and freeze check

1. Claim scope for the reference run (active-work if mutating; issue comment if
   ops-only).
2. Run **G-FRZ**: is a paid/live event in progress?
   - If yes: **do not** promote non-hotfix to production. Limit prod steps to
     pin *visibility* + optional freeze-blocked negative test (§6). Perform
     full promote/rollback on **staging only**.
   - If no: full path including production pin advance is allowed with gates.

### Step 1 — Show current pin (baseline)

| Action | Command / UI | Pass criteria |
|---|---|---|
| Read production deployment SHA | Vercel → Production deployment | SHA recorded |
| Resolve tag for that SHA | `git fetch --tags && git describe --tags <SHA>` (or matching annotated tag) | Tag `fromTag` recorded; if untagged, **tag baseline first** before calling the proof complete |
| Confirm `release` pointer | `git rev-parse origin/release` | It matches the Production deployment SHA; investigate any divergence before continuing |
| Record package.json version | `node -p "require('./package.json').version"` | Secondary only; note if ahead of tag |

**Output:** `fromTag` + `fromSHA` on the promote task.

### Step 2 — Select or cut candidate core version (`toTag`)

Pick one:

| Option | When to use | Actions |
|---|---|---|
| **A. Existing newer tag** | A reviewed tag already exists ahead of `fromTag` | Use it as `toTag` |
| **B. Cut new release** | Need a fresh candidate | Follow RELEASING cut-release on a green `main` SHA; security gate must pass; tag `toTag` |

**Pass criteria:** `toTag` is an annotated semver tag; GitHub Release exists or
is created; changelog/risk label known (#458) — e.g. safe mid-event / needs
freeze / breaking.

**Gating:** G-SEC on the release path; no production deploy yet if Production
Branch is correctly `release`. If prod still tracks `main`, cutting may already
have deployed — in that case the “candidate” must be rehearsed **before** merge
to `main`, and this proof should prefer option A on an already-tagged SHA or a
Preview deployment of the PR.

### Step 3 — Staging rehearsal (required)

1. Deploy or use a Vercel **Preview** of `toTag` (or the PR/SHA that will become
   `toTag`).
2. **Identity check (hard stop if failed):** prove Preview `DATABASE_URL` host
   is `the nonproduction resource named in the committed install map` (or approved nonprod), **not** Production
   (`docs/DEPLOYMENT.md`).
3. Exercise a short smoke path appropriate to the delta:
   - Always: boot, sign-in surface, one public event page, one admin read
   - If schema delta: migration applied cleanly on nonprod; post-deploy zero
     unexpected drift
   - If Tier C delta: targeted path (auth denial, checkout placeholder, consent
     display) without Production data
4. Complete **G-MIG** checklist items that apply (#460).
5. Complete **G-REH** sign-off on the promote task.

**Pass criteria:** rehearsal notes attached; no unresolved sev-1/2; nonprod
identity proof recorded (sanitized hostnames only — no secrets).

### Step 4 — Gate review before promote

Using [release-gating-matrix.md](./release-gating-matrix.md):

| Check | Owner |
|---|---|
| G-SEC green for release | CI / local security-gate |
| G-CI green for SHA | CI |
| G-SCH / G-MIG if schema | Schema claimant + checklist |
| G-REV if Tier C or schema | Independent reviewer |
| G-OWN | Mark / release owner approval on promote task |
| G-FRZ | Still clear (or hotfix-only path) |
| G-PIN | `fromTag` → `toTag` explicit; no `latest` |

**Abort** if any required gate is missing (§7).

### Step 5 — Promote pin (production)

Current sequence (Production Branch = `release`):

```bash
git fetch origin
git checkout release
git merge --ff-only <toSHA>    # SHA of toTag
git push origin release
# if tag not yet on this SHA:
git tag -a "vX.Y.Z" -m "vX.Y.Z — reference promote (#466)" <toSHA>
git push origin "vX.Y.Z"
```

Do not substitute a merge to `main` for this promote: `main` produces only the
Integration Preview. Any manual Vercel promotion is still a Production act and
requires the same independent review and recorded owner/Release-Manager gate.

**Pass criteria:**

- Production deployment SHA == `toSHA`
- `toTag` points at `toSHA`
- Pin inventory / promote task updated: site pin = `toTag`
- App healthy: HTTP 200 on critical routes; no deploy-time schema failure

### Step 6 — Post-promote verify

| Check | Pass |
|---|---|
| Vercel production deploy ready | Status Ready; alias on prod domain |
| Schema apply (if any) | Build logs show migrate success / empty diff; no data-loss flags |
| Smoke | Public home or event page; admin load with test auth if configured |
| Rollback readiness | Previous deployment + `fromTag` identified and one action away |

---

## 5. Failure path (rollback drill)

**Prefer staging** for the first rollback exercise. Production rollback only
when freeze-safe and owner-approved.

### 5.1 Staging rollback

1. After a successful Preview run of `toTag`, redeploy Preview at `fromTag`
   (or promote previous Preview deployment).
2. Confirm app boots on older pin against nonprod DB.
3. Confirm **no data surgery** was required (additive schema assumption: old
   code tolerates newer schema if a migration already applied — if rehearsal
   applied a migration, document that rollback of *code* left schema forward
   per RELEASING; destructive reverse migrations are out of scope).

### 5.2 Production rollback (when authorized)

| Method | When | Action |
|---|---|---|
| **Instant** | Prefer | Vercel → Deployments → Promote previous production deployment |
| **By tag** | If git pin must match | Re-point `release` to `fromTag` and push (FF-only discipline; never force-push history rewrite casually) |

**Pass criteria:** prod serves `fromSHA` again; smoke passes; incident note
records why promote was reversed; **no** ad-hoc Production SQL.

**Abort rule:** if a **destructive** migration ran between `fromTag` and
`toTag`, tag-based code rollback may be unsafe — stop and escalate (this is
why destructive schema is fully gated and freeze-forbidden).

---

## 6. Freeze path demo (negative test)

Purpose: prove non-hotfix promote is blocked or operator-warned during freeze.

1. Declare a synthetic freeze window on the promote task (or use a real one).
2. Attempt to schedule a non-hotfix pin advance `fromTag` → `toTag`.
3. **Expected:** G-FRZ fails; no production pin change; matrix marks lane **X**.
4. Optionally demonstrate **hotfix lane**: branch from `fromTag`, tiny safe doc
   or code fix, tag patch, gates including G-REV if Tier C — only if owner
   wants a real hotfix drill; otherwise document the procedure without
   shipping.

**Pass criteria:** written evidence that freeze blocked the promote (checklist
comment), or a real blocked PR/issue state.

---

## 7. Abort criteria (any time)

Stop the run and leave production on the last known good pin if:

| Condition | Action |
|---|---|
| Nonprod identity check fails or is ambiguous | Abort; fix env isolation (#88 lineage); never continue |
| Security gate fails (critical CVE / secrets) | Abort promote; do not tag as candidate pin |
| Schema guard would reject deploy (destructive/unknown) | Abort; rework migration |
| Freeze active and change is non-hotfix | Abort prod promote; use staging-only proof |
| Rehearsal finds sev-1/2 functional or data risk | Abort; file fix issues |
| Owner withholds G-OWN | Abort |
| Rollback path unclear (e.g. destructive migration already applied) | Abort further advances; escalate |

---

## 8. Success criteria (issue #466 acceptance)

| # | Criterion | Met when |
|---|---|---|
| S1 | Reference path documented | This runbook + filled promote task |
| S2 | Deliberate upgrade exercised on staging | Steps 2–3 complete with evidence |
| S3 | Production promote **or** explicit freeze-safe deferral | Step 5 done **or** Step 0 freeze path + staging-only promote recorded |
| S4 | Rollback exercised non-destructively | §5 staging (required) and/or prod if authorized |
| S5 | Freeze interaction demonstrated | §6 evidence |
| S6 | Integrates with mercury-fixes / RELEASING | Hotfix vs promote decision recorded; no parallel conflicting process |
| S7 | Gaps filed as follow-up issues | §9 list filed, not silent |
| S8 | cos-review | Independent review of the run results |

**Out of scope for success:** N-site rollout, monorepo split, multi-tenant
engine versions, perfect automation of promote UI.

---

## 9. Gaps → follow-up issues (template)

During the run, file issues rather than papering over gaps. Suggested titles:

| Gap observed | Suggested follow-up |
|---|---|
| Production deployment SHA diverges from `release` | Issue: reconcile the Vercel Production deployment and the `release` source-of-truth |
| Production untagged at baseline | Issue: tag hygiene / require tag on every prod deploy |
| No operator pin inventory UI | Optional scaffold under #464 |
| Migration checklist item missing | Amend #460 |
| Promote steps too manual | Automation under #462 (not blocking proof) |
| Preview Clerk incomplete for smoke | #216 / nonprod auth setup |
| Rollback after schema forward-only surprise | Document in #460; never destructive reverse on prod ad-hoc |

---

## 10. Integration with mercury-fixes

| Situation | Use |
|---|---|
| Event-week production break | **mercury-fixes** + RELEASING hotfix from **pinned** tag; G-REV if Tier C; additive schema only |
| Planned feature bundle to prod | **This reference promote path** (rehearsal → gates → pin advance) |
| Ambiguous “should we ship now?” | Freeze check first; if freeze → hotfix lane only; else promote path |

The reference implementation **must not** invent a third way to change
production.

---

## 11. Suggested timeline (execution phase)

| Day | Work |
|---|---|
| T0 | Preconditions checklist; open promote task; baseline pin |
| T0 | Rehearsal on Preview for `toTag` |
| T0 or T+1 | Gates + owner approval |
| T+1 | Promote (if freeze-safe) + verify |
| T+1 | Staging rollback drill (if not done in rehearsal) |
| T+1 | Freeze negative test write-up |
| T+2 | File gap issues; cos-review; close #466 with evidence links |

Keep the proof **small**: one tag delta, preferably code-only or already-rehearsed
additive schema — do not couple the first proof to a risky migration.

---

## 12. Acceptance mapping and cross-links

| Criterion (issue #466) | Section |
|---|---|
| Runbook “Reference implementation” linking #293 docs | This file |
| Deliberate upgrade on staging (prod if safe) | §4 |
| Rollback non-destructive | §5 |
| Gaps as follow-ups | §9 |
| mercury-fixes integration | §10 |
| cos-review | §8 S8 |

| Doc | Role |
|---|---|
| [version-pinning-model.md](./version-pinning-model.md) | Pin expression, precedence, advance rules (#464) |
| [release-gating-matrix.md](./release-gating-matrix.md) | Required gates per change type (#465) |
| [ADR-001](../adr/001-core-as-versioned-dependency.md) | Git-tag pin decision |
| [RELEASING.md](../RELEASING.md) | Commands for cut / hotfix / rollback |
| [DEPLOYMENT.md](../DEPLOYMENT.md) | Prod vs nonprod identity |
| Epic [#293](https://github.com/The-AIE/conference-os/issues/293) | Parent epic |

### Sibling design issues

| Issue | Use in this plan |
|---|---|
| #455 / ADR-001 | Pin unit and phases |
| #456 | Boundary; waivable for Phase A whole-app pin |
| #458 | Valid tags + risk labels for `toTag` |
| #460 | G-MIG checklist at Step 3–4 |
| #462 | Detailed promote pipeline; this plan is the proving instance |
| #464 | Pin model |
| #465 | Gate matrix |
