# ADR-001: Core packaging + pin/upgrade model for live event sites

| Field | Value |
|---|---|
| **Status** | **Accepted** (2026-08-03) |
| **Date** | 2026-07-23 |
| **Issue** | #455 (gate for EPIC #293) |
| **Deciders** | Mark Hinkle (owner); cos-review Tier C |
| **Extends** | `docs/RELEASING.md` (does **not** supersede) |
| **Downstream** | #456, #458, #460, #462, #464, #465, #466 |

---

## Context

ConferenceOS is today a **single monorepo Next.js app** with:

- **Multi-event, single-org, single deployment** — many `Event` rows in one Neon
  database, one Vercel project (`conference-os-vercel`), one production code
  revision at a time.
- A **shipped near-term release foundation** documented in `docs/RELEASING.md`:
  - Branch model: `main` = staging/preview, `release` = production
  - Semver tags (`vX.Y.Z`) + `.github/workflows/release.yml` GitHub Releases
  - Security gate on every release
  - Hotfix / freeze-window / rollback runbooks
  - #89 guarded `prisma migrate deploy` (additive-diff guard + post-deploy
    zero-drift verify in `scripts/build.mjs`)
  - Production triage via mercury-fixes against `release` / latest `v0.x` tag

What is **not** decided — and is the subject of this ADR — is how a **platform
core** becomes a **versioned dependency** that a live event site **pins** and
**upgrades deliberately** (never auto-latest), so:

1. The team can keep shipping on `main` while a live site stays on a stable
   revision through event week.
2. When (if) a second independent live deployment exists, each site can pin and
   upgrade on its own schedule without dragging the other.

EPIC #293 also requires an explicit call on whether **full multi-tenant
rearchitecture** is in or out of this work. Related product direction
(issue #4, reconfirmed 2026-08-03): **install-per-customer, and the customer
owns their install** — not a ConferenceOS-hosted multi-tenant SaaS where one
deployment serves many organizations' data. Each customer's site is its own
Vercel project + Neon database + pin, operated (or delegated) by that
customer. Do not build shared-tenant isolation speculatively; Phase B's
per-site promote/rollback cycle (#462) is something each customer's install
runs on its own schedule, not something ConferenceOS operates centrally on
their behalf.

### What "core as a versioned dependency" means *concretely* here

In this codebase, "core" is **not** yet a package. It is the product surface
that every live event site needs to run:

| Layer (today) | Examples | Versioned with core? |
|---|---|---|
| Application code | `src/app/**`, `src/components/**`, `src/lib/**` | Yes — same git revision |
| Data model + migrations | `prisma/schema.prisma`, `prisma/migrations/**` | Yes — coupled to code |
| Build/deploy contract | `scripts/build.mjs`, Vercel build, env contract | Yes |
| Event-specific *content* | seed data, Event rows, branding config, copy | No — data, not core |
| Event-site *custom code* | today: almost none; future: per-org themes, plugins | Out of core *if* it ever exists |

Until there is a package boundary (#456) and a second consumer, **core version
= monorepo semver tag** (`vX.Y.Z` pointing at an immutable git SHA). That is
already how releases work; this ADR names that tag as the **pin unit** and
defines how pins upgrade when N deployments > 1.

---

## Decision

**Adopt a phased *git-tag deployment pin* model. Defer npm (or monorepo
package) extraction until explicit go criteria are met. Reject multi-tenant
engine-version selection (per-event code revision in one process) for #293.**

### One-sentence summary

> A live event site runs ConferenceOS at an **exact semver git tag**; upgrades
> are **operator-initiated promotions** of that pin (rehearsal → freeze check →
> promote → rollback path); the existing `main`/`release` + tag pipeline is the
> **publisher** of candidate pins, not replaced by a package registry.

### Chosen model: Git-tag deployment pin (phased)

#### Phase A — Single live deployment (current state, N = 1)

This is already mostly implemented by `docs/RELEASING.md`. This ADR only
**names** the pin and makes upgrade rules explicit.

| Concept | Mechanism today |
|---|---|
| **Core version** | Annotated git tag `vX.Y.Z` on a SHA that also sits on `release` |
| **Pin** | Production runs whatever `release` points at; the last cut tag *is* the pin |
| **Pin location** | Git ref (`release` branch tip + matching `v*` tag); Vercel Production Branch = `release` |
| **Upgrade** | Deliberate cut-release: FF `release` to a reviewed `main` SHA → tag → push |
| **Never auto-latest** | `main` merges do **not** deploy prod; only advancing `release` does |
| **Freeze** | Stop promoting `main` → `release`; hotfixes only from the pinned tag |
| **Rollback** | Re-point `release` to previous tag / promote previous Vercel deployment |

No package extraction. No per-event engine field. No second Vercel project
required.

#### Phase B — Multiple independent live deployments (N ≥ 2)

Triggered only when go criteria (below) say we have **two or more independent
production deploy targets** (separate Vercel projects and/or separate orgs'
installs — not merely two `Event` rows in one DB).

| Concept | Mechanism |
|---|---|
| **Core version** | Same: immutable git tag `vX.Y.Z` (and GitHub Release artifact) |
| **Pin** | Each deployment pins **exactly one** tag (never a floating branch tip, never a semver range) |
| **Pin location** | (1) Deploy platform git ref for that project (Vercel production deploy from tag or from a per-site `release/<site>` branch that FF-only tracks a tag); (2) operator-visible pin record designed in #464 (doc/ops inventory first; optional app/DB surface later — not required to start) |
| **Upgrade** | Explicit promote action per site (#462): choose target tag → staging rehearsal on that site's nonprod → freeze/migration checklist (#460) → advance pin → verify → ready rollback to previous tag |
| **Never auto-latest** | No deploy target tracks `main` or `latest` for production. No Dependabot-style auto bump of the pin. |
| **Publisher vs consumer** | The monorepo continues to publish tags via RELEASING.md. Each live site *consumes* a tag. Cutting a release does **not** force any site to upgrade. |
| **Schema** | Still **install-per-DB**: each deployment has its own database. Migrations apply to that DB when *that* pin advances (#89 pipeline per deploy). No multi-version schema in one database. |

#### Phase C — Optional package extraction (only if needed)

npm / monorepo workspace packages (`@conference-os/core`, etc.) are a
**follow-on packaging technology**, not the pin model. Extract only when:

1. Phase B is live (real multi-deploy pins working), **and**
2. #456 boundary inventory shows a clean module split that pays for itself
   (e.g. substantial per-site custom code that must not fork the whole app), **and**
3. Go criteria below are all green and Mark re-approves extraction.

If extraction happens later, **the pin unit remains the core package's exact
semver**; this ADR's pin/upgrade *policy* does not change — only the artifact
that carries the version (git tag of monorepo → version of published package).

---

## Pin and upgrade mechanics (normative)

### How a live site pins a core version

1. **Unit of pin:** exact semver tag `vMAJOR.MINOR.PATCH` (immutable SHA).
   - Production pins are **exact**. Ranges (`^0.2.0`, `~0.2`, `latest`) are
     forbidden for live production pins.
2. **Where the pin lives (Phase A):** `release` branch tip ≡ last production
   tag (operator truth in git + Vercel production deployment).
3. **Where the pin lives (Phase B):** per-deployment git ref + operator-visible
   inventory (#464). Prefer the deploy platform as source of truth for *what is
   running*; inventory for *what should be running* and upgrade intent.
4. **Not a pin location:** a runtime DB field that selects different *code*
   builds per event inside one process (see rejected Option D). A DB field may
   later *record* the running version for display/audit (#464 scaffolding) —
   it must not *select* code.

### How a live site upgrades (deliberate only)

```text
[candidate tag published on monorepo]
        │
        ▼
[operator chooses site + target tag]     ← never automatic
        │
        ▼
[staging rehearsal on that site's nonprod]  (#462, F-44)
        │
        ▼
[migration safety checklist if schema delta] (#460, #89)
        │
        ▼
[freeze-window check: is an event live?]
        │          └── if live + non-hotfix: STOP or delay
        ▼
[advance pin to target tag / deploy]
        │
        ▼
[post-deploy verify + keep previous tag ready for rollback]
```

- **Normal upgrade:** promote a newer published tag after rehearsal.
- **Hotfix:** branch from the *pinned* tag, patch, tag `vX.Y.(Z+1)`, pin that;
  forward-port to `main` (existing RELEASING.md hotfix path).
- **Rollback:** re-pin previous tag / promote previous Vercel deployment. Safe
  only because schema stays additive across freeze windows (old code tolerates
  newer schema; see RELEASING.md).

### Relationship to `docs/RELEASING.md` (extend, do not supersede)

| RELEASING.md concept | This ADR |
|---|---|
| `main` / `release` branches | **Retained** as the integration + single-site production path (Phase A) and as the **tag publisher** in Phase B |
| Semver tags + GitHub Releases | **Elevated** to the universal pin unit for all phases |
| Security gate | Unchanged; still required before a tag is a valid candidate pin |
| Hotfix / freeze / rollback | Unchanged for Phase A; generalized per-site in Phase B via #462 |
| Package extraction language | Replaced by this ADR's phased decision (extraction deferred, not abandoned) |

A short "See also" pointer from RELEASING.md to this ADR is the only required
cross-link for #455 acceptance.

---

## Options considered

### Option A — npm package (publish core; sites pin in `package.json`)

**Idea:** Extract platform code into `@conference-os/core` (private registry or
GitHub Packages). Each live site is a thin Next.js shell whose `package.json`
pins `"@conference-os/core": "0.4.2"`.

| Pros | Cons |
|---|---|
| Familiar dependency model; exact pins are natural | Next.js App Router + RSC + Prisma + `src/app` routes do **not** extract cleanly as a library |
| Clear consumer/publisher split | Schema/migrations still need a per-install story; package ≠ DB |
| Enables true multi-repo event sites later | High upfront extraction cost before we have a second consumer |
| | Premature per Mark's own #293 comment: wait until >1 independent live deployment |

**Verdict:** Valid *future packaging technology* (Phase C), **not** the pin
model to adopt now. Reject as the #455 primary decision.

### Option B — Git tags / submodule / subtree (chosen: tags; reject submodule/subtree as primary)

**Idea (tags):** Core version = monorepo tag; deploy targets pin the tag.
**Idea (submodule/subtree):** Live site repos embed a path of this monorepo.

| Pros (tags) | Cons (tags) |
|---|---|
| Already shipping (`v0.1.0`, release.yml) | Multi-site ops need per-project pin discipline (#464) |
| Zero extraction; works with current Next.js shape | Custom per-site *code* still means forking or later packaging |
| Immutable, auditable, works with mercury-fixes | |
| Extends RELEASING.md instead of replacing it | |

| Pros (submodule/subtree) | Cons |
|---|---|
| Pin to SHA is explicit | Submodule UX is hostile; easy to desync |
| | Still requires extraction of a *path* boundary (#456 first) |
| | Worse than tags when the consumer is "the whole app" |

**Verdict:** **Git tags as pin unit — yes.** Submodule/subtree — no as primary
model; may appear later only if a site must vendor a path.

### Option C — Release channels (`stable` / `next`) with deliberate promote

**Idea:** Sites track a channel; promote `next` → `stable` as an operator step.

| Pros | Cons |
|---|---|
| Nice operator vocabulary | Channels are floating labels; production must still resolve to an exact version |
| Maps to "deliberate promote" | Alone does not answer packaging or schema |

**Verdict:** **Compatible overlay**, not a substitute. Optional later naming in
#462 ("promote this tag into the site's stable pin"). Under the hood, pins
remain exact tags. Do not make channel HEAD the production pin.

### Option D — Multi-tenant engine version (single deploy, per-event code/schema surface)

**Idea:** One Vercel deployment hosts all events; each `Event` (or org) has an
`engineVersion` field selecting which code/schema compatibility surface runs.

| Pros | Cons |
|---|---|
| One deploy to rule them all | Next.js is a single process / single build artifact — cannot run two App Router trees cleanly per request without a custom multi-build platform |
| | Multi-version Prisma schema in one database is operationally hostile |
| | Conflicts with issue #4's install-per-customer, customer-owned direction |
| | Huge complexity for zero current multi-customer demand |

**Verdict:** **Out of scope for #293. Explicitly rejected.** If multi-tenancy
returns, revisit under a dedicated EPIC after install-per-customer and
multi-deploy pins are proven — not as a shortcut to versioning.

---

## Multi-tenant rearchitecture: in or out?

| Question | Answer |
|---|---|
| Is full multi-tenant rearchitecture (Organization above Event, shared DB, per-tenant engine versions) **in** EPIC #293? | **No — out.** |
| What is the tenancy model assumed by this ADR? | **Install-per-customer, customer-owned** (issue #4 direction, reconfirmed 2026-08-03). One deployment ≈ one customer's own database and pin — not a ConferenceOS-hosted shared-tenant SaaS. |
| Multiple events under one org? | Already supported (multi-`Event` rows). They share one pin and one schema — correct for Phase A. |
| When does multi-tenant get reconsidered? | Only when a second real organization wants *hosted* isolation on shared infra; that is a separate Tier C EPIC, not a sub-issue of #293. |

---

## Go / no-go criteria for package-boundary and extraction work

These gates protect against speculative extraction (the failure mode #293's
own comments already flag).

### No-go (do not start extraction or multi-repo consumers)

- Only **one** independent live production deployment exists, **or**
- #456 core-vs-event-site inventory is not reviewed and accepted, **or**
- Schema is still mid-churn with unresolved launch blockers that make pin
  stability meaningless, **or**
- Proposed extraction requires non-additive schema multi-versioning in one DB.

### Go (may start extraction / Phase C design)

All of the following:

1. **≥ 2 independent live deployments** are real (or a firm committed date with
   infra provisioned) — not two events in one DB.
2. **Phase B pins work** for at least one site path (#466 reference impl done
   or in-flight with git-tag pins — extraction not required for #466).
3. **#456 boundary inventory** is merged and names a package surface that is
   not "the entire Next.js app."
4. **#458 versioning/changelog** for multi-consumer releases is agreed.
5. **cos-review + Mark approval** of the extraction plan (cost, registry,
   ownership, migration of first consumer).

### What #466 must prove without extraction

The reference implementation (#466) should prove on **one** live event site
path:

- Pin an exact tag
- Run production on that pin
- Stage an upgrade to a newer tag
- Promote or roll back

using **Phase A/B git-tag mechanics**, not an npm package. That keeps the
proof cheap and aligned with this ADR.

---

## Consequences

### Positive

- **Builds on shipped work** — zero throwaway of RELEASING.md, security gate,
  #89, mercury-fixes.
- **Honest about N = 1** — names today's pin without pretending we already have
  a multi-site package ecosystem.
- **Clear upgrade contract** — deliberate only; freeze-friendly; rollback via
  previous tag.
- **Unblocks design siblings** with a stable answer:
  - #456 inventories a boundary *assuming git-tag core*, package optional later
  - #458 extends semver/changelog for multi-consumer tags
  - #460 checklist applies to any pin advance that carries schema
  - #462 promote pipeline is "advance this site's pin to tag T"
  - #464 pin surface records git-tag pins (not engine selectors)
  - #465 gating serializes pin advances that touch schema/prod
  - #466 proves pin+upgrade without extraction

### Negative / accepted costs

- **No magic isolation for two events in one deploy** — they share a pin. That
  is correct for a single customer's install; a second customer needs a
  second, customer-owned install, not engine versions.
- **Phase B ops discipline** — operators must manage per-project pins; we will
  need inventory (#464) and promote runbooks (#462) before N grows.
- **Extraction still hard later** — deferring does not make Next.js packaging
  easy; it only avoids paying the cost before demand is real.

### Risks if this ADR is ignored

- Premature monorepo split → weeks of thrash, broken deploys, dual maintenance.
- Auto-tracking `main` on a second site → mid-event breakage.
- Engine-version field → false confidence; cannot actually run two builds.

---

## Implementation notes (for downstream issues only — not this PR)

This ADR is **docs only**. No code, no package.json changes, no schema.

Suggested ownership after merge:

| Issue | How this ADR constrains it |
|---|---|
| #456 | Inventory "core" as monorepo surface first; mark package-split candidates as Phase C |
| #458 | Tag-facing changelog + upgrade-risk labels (safe mid-event / needs freeze / breaking) |
| #460 | Checklist fires on pin advance with schema delta |
| #462 | Promote interface: `(site, fromTag, toTag) → rehearse → promote → rollback` |
| #464 | Pin record = exact tag string; no code-selection semantics |
| #465 | cos-schema/cos-review on pin advances that include schema or Tier C |
| #466 | Git-tag pin proof on one site; extraction not in scope |

---

## Status and review

- **Status:** **Accepted 2026-08-03.** Mark reviewed and approved the chosen
  model directly (phased git-tag pin; defer npm extraction until Phase B is
  real and pays for itself; reject Option D's multi-tenant engine-version
  selection), and reconfirmed the tenancy assumption it depends on:
  install-per-customer, customer-owned — not a ConferenceOS-hosted
  shared-tenant SaaS. Phase B mechanics (#462 promote/rollback, #464 pin
  inventory) remain designed-but-dormant until a real second independent
  live deployment actually exists; no new engineering is triggered by this
  acceptance.
- **Supersedes:** None (first ADR under `docs/adr/`).
- **Amends:** Introductory "deferred until >1 deployment" language in
  `docs/RELEASING.md` with a pointer here; operational procedures in RELEASING
  remain authoritative for Phase A.

### Acceptance checklist (issue #455)

- [x] ADR under `docs/` with Decision, Context, Options, Consequences, Status
- [x] Explicit pin + deliberate-upgrade mechanics for the chosen model
- [x] Explicit relationship to RELEASING.md (extend, not supersede)
- [x] Explicit go/no-go for package-boundary / extraction work
- [x] Cross-link from RELEASING.md
- [x] Linked from EPIC #293 (issue comment after merge)
- [x] cos-review (Tier C) + Mark approval → Status: Accepted
