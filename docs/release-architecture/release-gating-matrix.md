# Release gating matrix (multi-version / multi-site live sites)

| Field | Value |
|---|---|
| **Issue** | [#465](https://github.com/mrhinkle/conference-os/issues/465) |
| **Parent epic** | [#293](https://github.com/mrhinkle/conference-os/issues/293) |
| **Status** | Design (docs only) |
| **Depends on** | [Version pinning model](./version-pinning-model.md) (#464); ADR-001; existing security gate |
| **Siblings** | [Reference implementation plan](./reference-implementation-plan.md) (#466); migration checklist (#460); staged promote (#462) |
| **Extends** | [`docs/RELEASING.md`](../RELEASING.md), security-gate workflow, merge-cadence / Tier C expectations |

---

## 1. Purpose

When live event sites pin core versions (global today; per-site later), **schema
and production pin changes must stay serialized and reviewed**. Parallel agent
work must not race a production pin or a schema apply.

This document is the **gate matrix**: for each change type, which reviews and
checks are required before the change may merge to `main`, land on `release`,
or advance a production pin.

**Scope note (ADR-001, accepted 2026-08-03):** every "Mark" reference below
(notably **G-OWN**) is the canonical ConferenceOS install's authority
(Phase A — today's only production deployment). A future Phase B
customer-owned install's **G-OWN** approval is that customer's (or their
delegated operator's) own call on their own site — Mark's authority does not
extend to a customer's pin advance. All other gates (G-SEC, G-CI, G-SCH,
G-REV, G-REH, G-MIG, G-FRZ, G-PIN) are unaffected by who owns the site.

It does **not** rewrite CI. It names how existing gates compose with pin
advances for multi-version live reality.

---

## 2. Gate definitions

| Gate ID | Name | What it is | Who / what enforces |
|---|---|---|---|
| **G-SEC** | Security gate | Hard-fail critical dependency CVEs (`npm audit`) + leaked secrets (gitleaks); report high/OSV | `.github/workflows/security-gate.yml`; `npm run security:gate`; required by `release.yml` before GitHub Release |
| **G-CI** | Green integration | `prisma generate`, `npm run typecheck:ci`, focused tests, risk-appropriate lint; `npm run build` before merge to `main` | PR checks + agent gate in `AGENTS.md` / merge-cadence |
| **G-SCH** | cos-schema | Schema claim serialization + migration present + additive-diff discipline + deploy guard awareness | Open PR body claim naming `prisma/schema.prisma` models; `.github/workflows/schema-migration-guard.yml`; `scripts/build.mjs` additive guard + `prisma migrate deploy` (#89 path); human schema review |
| **G-REV** | cos-review | Independent human/agent Tier C review — implementer does **not** self-merge | Reviewer other than author; required for money/consent/auth/security/schema/architecture |
| **G-OWN** | Owner authorization | Explicit Mark (owner) approval for production pin advance, destructive schema, or freeze-window exception | Documented in promote task / PR approval from owner |
| **G-REH** | Staging rehearsal | Exercise target pin on nonproduction (`conference-os-nonprod` / Preview) before production pin advance | Operator runbook (#462); identity check that DB is nonprod |
| **G-MIG** | Migration safety checklist | Checklist from #460 before any pin advance that carries schema delta | Operator completes checklist; links evidence on promote task |
| **G-FRZ** | Freeze-window check | Is a live event in progress? Non-hotfix promotes blocked; schema additive-only | Operator + RELEASING freeze rules |
| **G-PIN** | Pin advance discipline | Exact `fromTag` → `toTag`; never auto-latest; inventory/release notes updated | [version-pinning-model.md](./version-pinning-model.md) |

**Always on for production-bound work:** **G-SEC** (security-gate hard-fail on
critical CVE + secrets remains compatible and mandatory). This matrix never
weakens it.

---

## 3. Change-type × gate matrix

Legend: **R** = required · **C** = conditional · **—** = not required ·
**X** = forbidden in this lane

### 3.1 Primary matrix

| Change type | Description / examples | G-SEC | G-CI | G-SCH | G-REV | G-OWN | G-REH | G-MIG | G-FRZ | G-PIN |
|---|---|---|---|---|---|---|---|---|---|---|
| **Code-only (app)** | UI, lib, routes with no schema, no money/consent/auth semantics change; merge to `main` | R | R | — | — | — | — | — | C¹ | — |
| **Code-only → production pin** | Promote a code-only SHA to production pin (cut-release / advance `release` or current prod branch) | R | R | — | C² | R³ | R | — | R | R |
| **Additive schema** | New model/enum/index/optional field/enum value; migration file present | R | R | R | R | —⁴ | C⁵ | R⁶ | R | C⁶ |
| **Destructive / non-additive schema** | Drop/rename/narrow column; required field on existing table; data backfill that can fail mid-event | R | R | R | R | R | R | R | R⁷ | R |
| **Config / env / deploy contract** | Vercel env, `vercel.json` / `scripts/build.mjs` behavior, Production Branch, DATABASE_URL scope, Clerk/Stripe keys | R | C⁸ | — | R⁹ | R | C¹⁰ | — | R | C¹¹ |
| **Tier C: money / consent / auth / security** | Payments, tickets inventory, SMS consent/STOP, authz, webhooks signatures, secrets handling — with or without schema | R | R | C¹² | R | C¹³ | C¹⁴ | C¹² | R | C¹⁴ |
| **Core public API change** | Once boundary exists (#456): breaking or risk-labeled change to core surface consumed by sites | R | R | C | R | R | R | C | R | R |
| **Hotfix during freeze** | Smallest fix from pinned tag; still may touch Tier C | R | R | C¹⁵ | R¹⁶ | R | C¹⁷ | C¹⁵ | R¹⁸ | R |
| **Non-hotfix promote during freeze** | Advance pin with non-hotfix `main` work while event live | R | R | — | — | — | — | — | **X** | **X** |

**Notes**

1. **C¹** — If a freeze is active, do not advance `release` or manually promote
   a deployment without hotfix discipline. Merges to `main` remain Integration
   Preview changes and do not advance Production.
2. **C²** — cos-review if the promoted bundle includes any Tier C commits since
   last pin (prefer reviewing those PRs pre-merge; re-check at promote).
3. **R³** — Owner (or designated release owner) signs the promote task. Not
   every app PR needs Mark; every **production pin advance** does until a
   broader release owner roster exists.
4. **—⁴** — Additive schema to `main` needs G-SCH + G-REV; owner gate fires when
   that schema will **apply on production** (pin advance / prod deploy).
5. **C⁵** — Rehearsal required before production apply; not required for a
   Preview-only experiment that never promotes.
6. **R⁶ / C⁶** — Checklist required before prod schema apply; pin discipline
   required when the schema ships *as part of* a pin advance (always in Phase A
   single-deploy).
7. **R⁷** — Destructive schema is **forbidden during freeze** except owner
   emergency with written rollback; prefer wait until freeze ends. Outside
   freeze still needs full gates.
8. **C⁸** — CI if repo files change; pure dashboard env edits use deploy
   verify instead of `tsc`.
9. **R⁹** — Config that touches auth, payments, DB identity, or build schema
   path is Tier C review.
10. **C¹⁰** — Rehearse env-sensitive paths on Preview when feasible without
    copying Production secrets into nonprod.
11. **C¹¹** — Changing Production Branch or prod git ref *is* a pin-model
    change → G-PIN + G-OWN.
12. **C¹²** — If the Tier C change includes schema.
13. **C¹³** — Owner authorization for production enablement of real money keys,
    consent policy flips, or auth fail-open risks; normal Tier C code PRs use
    G-REV without always needing G-OWN.
14. **C¹⁴** — When the change rides a production pin advance.
15. **C¹⁵** — Hotfix schema **additive only** during freeze (RELEASING.md).
16. **R¹⁶** — mercury-fixes / RELEASING: Tier C still gets cos-review even as
    hotfix — no skip.
17. **C¹⁷** — Prefer Preview rehearsal; allow abbreviated path for
    sev-1 with owner approval and documented risk.
18. **R¹⁸** — Freeze check still runs: hotfix is the *allowed* lane, not a
    free-for-all.

### 3.2 Compact “required before production pin advance” view

For any **production pin advance** (Phase A global pin or Phase B site pin):

| If the delta includes… | Minimum extra gates beyond G-SEC + G-CI + G-PIN + G-FRZ + G-OWN |
|---|---|
| App code only | G-REH |
| Additive schema | G-SCH + G-REV + G-REH + G-MIG |
| Destructive schema | G-SCH + G-REV + G-OWN (already) + G-REH + G-MIG; no freeze |
| Tier C surfaces | G-REV (+ G-SCH/G-MIG if schema) |
| Hotfix only (freeze) | G-REV if Tier C; additive schema only; abbreviated G-REH only with G-OWN |

---

## 4. Serialization rules

### 4.1 What must be single-flight

| Resource | Lock holder | How agents detect “in flight” |
|---|---|---|
| **`prisma/schema.prisma` + migrations** | One open PR body claim naming models touched | Read open PR claims and diffs touching `prisma/**`; do not start overlapping schema |
| **Production pin advance** | One promote task / release owner at a time per site | Open “promote” issues/PRs; inventory row “promote in progress”; do not cut two releases racing the same site |
| **Production Neon schema apply** | Effectively the Vercel Production deploy of the pin that carries migrations | Do not parallel-merge two schema PRs expecting both to apply cleanly without ordering; rebase and serialize |
| **Production env / DB URL / Production Branch** | Owner-only single flight | Never agent-edit without claim + G-OWN |

### 4.2 Agent protocol (summary)

1. **Claim** exact scope in the open PR body before mutating work (the
   concurrent-agents protocol); `docs/active-work.md` is historical only.
2. **Schema claim** is exclusive. Additive-only edits; no reformat/rename of
   unrelated lines.
3. **Pin advance** is a separate claimed operation from feature implementation.
   Landing code on `main` deploys the Integration Preview and does not advance
   the production pin. Only an authorized fast-forward of `release` does.
4. **No self-merge of Tier C** (G-REV). Schema and pin advances inherit that
   bar when they touch Tier C or production apply.

### 4.3 Multi-site (Phase B)

- Schema apply is **per database / per site**. Site A’s pin advance does not
  migrate Site B’s DB.
- Serialization is **per site** for pins; **per monorepo** for publishing tags
  and for shared migration *history design* (migration files still land on
  `main` in order).
- Two sites may rehearse the same candidate tag in parallel; they must not
  share a production database.

---

## 5. Freeze-window interaction

From [`docs/RELEASING.md`](../RELEASING.md), restated for gates:

| Activity during freeze | Allowed? | Gates |
|---|---|---|
| Merge non-prod-ready work to `main` that **does not** deploy prod | **Yes** | G-CI; `main` remains Integration Preview |
| Promote `main` → production pin (non-hotfix) | **No** | G-FRZ → **X** |
| Hotfix from pinned tag | **Yes** | G-SEC, G-CI, G-REV if Tier C, G-OWN, G-PIN; schema additive-only (G-SCH) |
| Additive schema via hotfix | Only if required for the fix | G-SCH + G-MIG + additive-only; never destructive |
| Destructive schema | **No** (owner emergency only, written plan) | Full matrix + G-OWN |
| Auto pin bump / “deploy latest” | **No** | G-PIN forbids |

Confirm Neon PITR backup freshness before the event (#90) — operational
prerequisite, not a substitute for the matrix.

---

## 6. Compatibility with current automation

| Mechanism | Role in matrix |
|---|---|
| `security-gate.yml` + `npm run security:gate` | **G-SEC** — hard-fail critical CVE + secrets; unchanged |
| `schema-migration-guard.yml` | Part of **G-SCH** pre-merge (schema.prisma change requires migration file) |
| `scripts/build.mjs` on Vercel | Deploy-time schema apply with additive guard; fails closed on destructive/unknown SQL |
| `release.yml` | Creates GitHub Release only after security gate; publishes candidate pin tags |
| mercury-fixes | Hotfix triage against `release` / latest `v0.x`; still honors G-REV for Tier C |
| merge-cadence / agent-qa | G-CI + G-REV process for ordinary PRs |

This matrix is **docs-first**. Optional later: CI label checks (`needs-cos-review`,
`needs-cos-schema`) — not required for #465 acceptance.

---

## 7. Acceptance mapping (issue #465)

| Criterion | Where satisfied |
|---|---|
| Gate matrix in `docs/` | §3 tables |
| Schema + prod pin stay serialized + reviewed | §4 + G-SCH / G-REV / G-PIN / G-OWN |
| Freeze-window: hotfix only; additive schema only | §5 |
| Compatible with security-gate hard-fail | §2 G-SEC, §6 |
| Linked from sibling pin + reference docs | This file; see also version-pinning + reference-implementation |

**Note:** Issue acceptance also asks for links from RELEASING + migration
checklist. Those inbound links land when RELEASING / #460 checklist PRs adopt
this path; this delivery publishes the matrix under
`docs/release-architecture/` for those cross-links.

---

## 8. Cross-links

| Doc | Role |
|---|---|
| [version-pinning-model.md](./version-pinning-model.md) | What a pin is and how it advances (#464) |
| [reference-implementation-plan.md](./reference-implementation-plan.md) | Exercise gates on one site (#466) |
| [ADR-001](../adr/001-core-as-versioned-dependency.md) | Packaging + pin unit decision |
| [RELEASING.md](../RELEASING.md) | Cut-release / hotfix / freeze / rollback |
| [DEPLOYMENT.md](../DEPLOYMENT.md) | Prod vs nonprod DB identity |
| Epic [#293](https://github.com/mrhinkle/conference-os/issues/293) | Parent epic |
