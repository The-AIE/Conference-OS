# Versioning + changelog scheme for multi-consumer core releases

| Field | Value |
|---|---|
| **Status** | Draft (docs only — extends, does not replace, RELEASING.md) |
| **Date** | 2026-07-23 |
| **Issue** | [#458](https://github.com/theaie/conference-os/issues/458) |
| **Parent epic** | [#293](https://github.com/theaie/conference-os/issues/293) — release architecture |
| **Depends on** | [ADR-001](../adr/001-core-as-versioned-dependency.md) (pin unit = exact git tag) |
| **Companion** | [Core package boundary](./core-package-boundary.md) (#456) |
| **Authoritative Phase A ops** | [`docs/RELEASING.md`](../RELEASING.md) |

---

## Purpose

When more than one live event site **pins** a ConferenceOS core version (ADR-001
Phase B), each site must upgrade **deliberately** and know:

1. What changed between its pin and a candidate tag.
2. Whether the upgrade is safe mid-event, needs staging rehearsal, or is
   freeze-only.
3. Whether schema/migrations, public API, or env contracts move.

This document extends the semver policy already in `docs/RELEASING.md` for
**multi-consumer** tags. It does **not** change the single-deploy cut-release
path (tag → GitHub Release → advance `release`).

**Pin unit (all phases):** exact semver git tag `vMAJOR.MINOR.PATCH` on an
immutable SHA. Ranges (`^`, `~`, `latest`) are forbidden for production pins.

---

## Relationship to RELEASING.md

| Topic | Where it lives |
|---|---|
| How to cut a release, hotfix, freeze, rollback (N = 1) | **RELEASING.md** (authoritative) |
| Security gate, scale gate | RELEASING.md |
| What PATCH / MINOR / MAJOR *promise* to pinned consumers | **This doc** |
| Changelog sections + upgrade-risk tags | **This doc** |
| Deprecation windows | **This doc** |
| How a consuming site learns what changed | **This doc** |
| Core vs event-site *content* of a release | [core-package-boundary.md](./core-package-boundary.md) |

---

## Semver policy for pinned consumers

Current product version: **`0.1.0`** (`package.json`, keep in sync with git tag).
`0.x` through beta; **`1.0.0` at GA** (after launch-blockers listed in RELEASING.md).

### Compatibility matrix

| Bump | Code-only changes | Schema / migrations | Public API / env contract | Pinned site expectation |
|---|---|---|---|---|
| **PATCH** `x.y.Z` | Bugfixes, security, performance with **no** intentional behavior break | **No** migration files; **no** Prisma model/field shape change. Hotfix may ship **additive** schema only if required for safety — then mark `schema-touching` and prefer MINOR if not emergency | No removal/rename of documented routes, service exports, env var *meanings* | Safe to take during freeze **if** risk tag is `safe-anytime` or `event-freeze-only-hotfix` |
| **MINOR** `x.Y.0` | New features, additive UI, new optional flags | **Additive** migrations OK (new tables/columns/indexes; old code must tolerate new schema) | Additive endpoints, optional env vars, new feature flags default **off** | Old pins keep running on old tag; upgrade after staging rehearsal |
| **MAJOR** `X.0.0` | Intentional breaks | Non-additive schema **forbidden during live freeze**; at GA, MAJOR is the only place for planned removals after deprecation | Removals, renames, required new env, auth contract breaks | Never mid-event; coordinated upgrade window |

### Schema-affecting vs code-only (decision tree)

```text
Does the tag introduce or modify prisma/migrations/** or schema.prisma?
  NO  → code-only. PATCH if fix-only; MINOR if feature.
  YES → schema-touching.
        Is the change strictly additive (old code + new code both OK)?
          YES → MINOR (or PATCH only for emergency hotfix — rare; document).
          NO  → MAJOR (post-1.0) or explicit pre-1.0 breaking MINOR (see below)
                + migration safety checklist (#460) + staging rehearsal.
```

**Additive-only during live events** remains absolute (RELEASING.md freeze
window). A “breaking” schema change is never a freeze-path hotfix.

### Pre-1.0 (`0.x`) vs post-1.0

| Policy | Pre-1.0 (`0.Y.Z`) | Post-1.0 (`X.Y.Z`, X ≥ 1) |
|---|---|---|
| Breaking changes | **Allowed on MINOR** (`0.Y → 0.Y+1`) when unavoidable, but must be labeled `breaking` + upgrade-risk `requires-staging-rehearsal` or harder. Prefer deprecation first. | **Only on MAJOR** |
| PATCH stability | PATCH must not break pinned consumers that already run that MINOR line | Same |
| Default feature flags | New flags default **off** | Same |
| Deprecation before removal | Strongly recommended | **Required** (see windows below) |
| Live-site promise | Best-effort stability on the **pinned** tag; upgrading across MINORs is an operator decision | Same pin model; stronger cross-MINOR guarantees within a MAJOR |

**0.x honesty:** ConferenceOS is still pre-GA. Pinned live sites should treat
**MINOR upgrades as potentially breaking** unless release notes say otherwise.
PATCH lines on the same MINOR are the stability contract for event week.

### Hotfixes and older minors (mercury-fixes)

| Situation | Version action |
|---|---|
| Prod pin is `v0.2.3`; critical bug | Branch from `v0.2.3` → ship `v0.2.4` → pin that; **forward-port** to `main` (RELEASING.md) |
| `main` already has `0.3.0` features | Do **not** force live site onto `0.3.x` for a hotfix; patch the **pinned minor line** |
| Same bug on multiple live pins | Cherry-pick patch release per minor line if still supported; document supported minors in release notes |
| Schema needed in hotfix | Additive only; tag as `schema-touching` + `event-freeze-only-hotfix` |

Unsupported: auto-merging all live sites to latest minor when a patch ships.

---

## Upgrade-risk taxonomy

Every GitHub Release (and any promote checklist) **must** carry exactly one
primary risk tag, plus optional secondary tags.

| Tag | Meaning | When to use |
|---|---|---|
| **`safe-anytime`** | No schema, no required env, no auth/payment contract change; pure bugfix or docs | Most PATCHes |
| **`requires-staging-rehearsal`** | Behavior or data-path change; run nonprod rehearsal before prod pin advance | MINORs with features; any non-trivial PATCH |
| **`schema-touching`** | Includes migration(s) or schema.prisma delta | Any additive migration; always pair with rehearsal |
| **`event-freeze-only-hotfix`** | Intended for live-event freeze path; minimal diff from pinned tag | Hotfix cut from prod tag |
| **`breaking`** | Known consumer break (API, env, auth, removed flag, non-tolerant data) | Pre-1.0 MINOR or post-1.0 MAJOR |
| **`config-env`** | New/changed env vars or deploy settings | Even if code is PATCH |

**Compose freely**, e.g. `schema-touching` + `requires-staging-rehearsal`.  
**Never** label a schema migration `safe-anytime`.

### Mid-event decision guide

| Live event in progress? | Allowed promote |
|---|---|
| Yes | Only `event-freeze-only-hotfix` (and usually `safe-anytime` or carefully reviewed additive `schema-touching`) |
| No | Any tag after rehearsal appropriate to risk |
| Schema non-additive | **Blocked** until after event + MAJOR/planned window |

---

## Changelog discipline

### Source of truth

1. **GitHub Release body** for tag `vX.Y.Z` (generated by `.github/workflows/release.yml`, then **human-edited** for risk tags and consumer sections).
2. Optional: append the same skeleton into release PR description when cutting.
3. `package.json` `version` stays in sync with the tag (RELEASING.md).

Prefer **conventional commits** / labeled PRs so generated notes are skimmable:

| Prefix / label | Changelog bucket |
|---|---|
| `fix:`, `security:` | Fixes |
| `feat:` | Features |
| `refactor:` (user-visible) | Notes or Features |
| `docs:` | Usually omitted from consumer notes unless operator-facing |
| Schema PR / `prisma/` paths | **Schema & migrations** (required section if any) |

### Required consumer-facing sections

Every multi-consumer release note includes these headings (use `None` if empty):

1. **Upgrade risk** — primary tag + secondaries  
2. **Summary** — 2–5 sentences for an operator  
3. **Schema & migrations** — files, additive?, rollback note  
4. **Config / env** — new, changed, removed variables  
5. **Public API** — REST `/api/v1`, webhooks, MCP tools, server-action contracts that external clients use  
6. **Operational** — freeze relevance, hotfix lineage, mercury-fixes notes  
7. **Deprecations** — what is deprecated, removal target version  
8. **Event-site / content** — only if monorepo still ships hard-coded tenant content (see boundary doc); else “N/A — data only”

Internal-only refactors may be collapsed under Summary as “internal.”

### Example release-note skeleton

Copy into the GitHub Release body after the workflow generates raw notes:

```markdown
# ConferenceOS v0.2.0

**Upgrade risk:** `requires-staging-rehearsal` `schema-touching`

## Summary
Additive volunteer roster + report. No auth contract changes. Safe for
non-live sites after staging rehearsal; do not promote mid-event unless
escalated as hotfix.

## Schema & migrations
- `prisma/migrations/20260722_add_volunteers/` — additive tables
  `VolunteerNeed`, `VolunteerSignup`
- Additive: **yes** (old `v0.1.x` code tolerates new tables)
- Rollback: re-pin previous tag; tables remain (no drop)

## Config / env
- None

## Public API
- None removed
- New: organizer reports key `volunteers` (authz unchanged)

## Operational
- Not an `event-freeze-only-hotfix`
- Forward-port: n/a (cut from main)
- Rehearsal: run migrate on nonprod, smoke volunteer sign-up + report export

## Deprecations
- None

## Event-site / content
- None (no tenant homepage / brand constant changes)

## Raw commits
<!-- leave workflow-generated list below -->
```

Template path for copy-paste: this section (authoritative). Optional future file:
`.github/release-note-template.md` if automation wants a static path — not
required for #458.

---

## Deprecation windows

| Surface | Pre-1.0 | Post-1.0 |
|---|---|---|
| Public REST/MCP fields | Announce in MINOR; remove no earlier than **next MINOR** (prefer two minors when clients exist) | Announce in MINOR; remove only in **MAJOR**; minimum **one minor of deprecation** (≥ 30 days when a live pin exists) |
| Env vars | Document replacement in `config-env`; keep read fallback one MINOR | Same + MAJOR for hard removal |
| Feature flags | Rename via new flag + dual-read; remove old key after one MINOR | Same |
| Prisma columns | **No drop/rename** in freeze; soft-deprecations only (stop writing) until MAJOR maintenance window | Drop/rename only in MAJOR with migration runbook |
| Hard-coded event-site modules | Prefer move to data (boundary doc) over silent delete | N/A once extracted |

**Deprecation entry format** (in release notes):

```text
DEPRECATED (since v0.2.0, remove target v0.4.0 or v1.0.0):
  ENV OLD_WEBHOOK_SECRET → use WEBHOOK_SECRET
  Consumers: update Vercel env before upgrading past remove target.
```

---

## How a consuming event site learns what changed

### Phase A (single live deployment — today)

| Channel | What the operator does |
|---|---|
| **GitHub Releases** | Open `vX.Y.Z` release; read Upgrade risk + Schema sections first |
| **Git tags** | `git tag -l 'v*' --sort=v:refname`; `git log v0.1.0..v0.2.0 --oneline` |
| **Diff** | `git diff v0.1.0..v0.2.0 -- prisma/ src/lib/ src/app/api/` |
| **RELEASING.md path** | Cut-release already publishes the tag + release notes |
| **Freeze** | Stop promoting; only hotfix tags from pin |

There is no separate consumer repo yet: **publisher and consumer are the same
deploy**. Learning = reading the release you are about to FF onto `release`.

### Phase B (multiple independent pins)

| Channel | Contract |
|---|---|
| **Candidate list** | Only tags with a GitHub Release and green security gate are valid pins |
| **Release notes** | Mandatory risk tags; site operator skims before promote (#462) |
| **Pin inventory** | Record current pin per site (#464) — compare `fromTag` → `toTag` |
| **Changelog URL** | GitHub Releases for the monorepo (or core package later); no separate private feed required initially |
| **Schema delta** | CI artifact or promote checklist runs migration safety (#460) against that site’s nonprod DB |
| **Never** | Dependabot-style auto bump; tracking `main` for production |

### What “deliberate upgrade” looks like

```text
1. Operator sees new GitHub Release v0.3.1 (risk tags visible)
2. Compares site pin v0.2.4 → v0.3.1 notes (schema? env? breaking?)
3. Staging rehearsal on site nonprod (#462 / F-44)
4. If schema-touching → migration checklist (#460)
5. If event live → only event-freeze-only-hotfix path
6. Advance pin to exact tag; keep previous tag ready for rollback
```

### Machine-readable (optional later)

Not required for #458 acceptance. Future-friendly fields in release body HTML
comment or release asset:

```json
{
  "version": "0.2.0",
  "upgradeRisk": ["requires-staging-rehearsal", "schema-touching"],
  "schemaTouching": true,
  "breaking": false,
  "minCompatiblePin": "0.2.0"
}
```

---

## Compatibility with single-deploy cut-release path

Unchanged procedures (do not regress):

1. Tag `vX.Y.Z` on reviewed SHA; push tag → `release.yml` GitHub Release.  
2. `package.json` version sync.  
3. Hotfix from prod tag; forward-port to `main`.  
4. Freeze: no `main` → `release` promote except hotfixes.  
5. Security gate still blocks release creation on critical failures.

**Additive only:** human edits to the generated GitHub Release body (risk tags +
sections above). No requirement to change CI publish target or extract npm for
this scheme to work.

---

## Worked examples

### A. Code-only PATCH during freeze

- Bug: check-in QR fails for a ticket role.  
- Branch from pinned `v0.2.3` → fix → `v0.2.4`.  
- Risk: `safe-anytime` `event-freeze-only-hotfix`.  
- Schema: None.  
- Sites on `0.2.3` may pin `0.2.4` after quick smoke; sites on older minors get cherry-pick only if still supported.

### B. MINOR with additive schema

- Feature: vendor tracker tables.  
- Tag `v0.3.0` from `main`.  
- Risk: `requires-staging-rehearsal` `schema-touching`.  
- Live event site stays on `v0.2.4` until after event; then rehearse and promote.

### C. Pre-1.0 breaking MINOR

- Rename required env `CRON_SECRET` → `COMMS_CRON_SECRET` with no fallback.  
- Must ship as `0.Y+1`, tags `breaking` + `config-env` + `requires-staging-rehearsal`.  
- Prefer dual-read deprecation in `0.Y` first.

---

## Acceptance mapping (#458)

| Criterion | Where satisfied |
|---|---|
| Versioning/changelog doc linked from RELEASING | This file + RELEASING “See also” |
| Upgrade-risk taxonomy | [Upgrade-risk taxonomy](#upgrade-risk-taxonomy) |
| Pre-1.0 vs post-1.0 policy | [Pre-1.0 vs post-1.0](#pre-10-0x-vs-post-10) |
| Example release-note skeleton | [Example release-note skeleton](#example-release-note-skeleton) |
| Single-deploy path preserved | [Compatibility with single-deploy](#compatibility-with-single-deploy-cut-release-path) |

---

## See also

- Epic [#293](https://github.com/theaie/conference-os/issues/293)
- [ADR-001: Core packaging + pin/upgrade model](../adr/001-core-as-versioned-dependency.md)
- [Core package boundary](./core-package-boundary.md) (#456)
- [`docs/RELEASING.md`](../RELEASING.md)
- Migration safety **#460**, promote pipeline **#462**, pin surface **#464**, release gating **#465**
