# Version pinning model (per-event and global)

| Field | Value |
|---|---|
| **Issue** | [#464](https://github.com/The-AIE/conference-os/issues/464) |
| **Parent epic** | [#293](https://github.com/The-AIE/conference-os/issues/293) — release architecture: core as a versioned dependency |
| **Status** | Design (docs only) |
| **Depends on** | [ADR-001](../adr/001-core-as-versioned-dependency.md) (pin unit = exact git tag); versioning scheme (#458) for valid pin strings |
| **Siblings** | [Release gating matrix](./release-gating-matrix.md) (#465); [Reference implementation plan](./reference-implementation-plan.md) (#466) |
| **Authoritative Phase A runbook** | [`docs/RELEASING.md`](../RELEASING.md) — this doc names the pin; it does not replace cut-release / hotfix procedures |

---

## 1. Purpose

ConferenceOS is a **single Next.js application** deployed once to production
(`conference-os-vercel`), with many `Event` rows in one Neon database. There is
no separate process or build per event today. Live events therefore share one
running code revision.

Epic #293 requires that a live site **pins** a core version and **upgrades
deliberately** — never by silently tracking `main` or `latest`. This document
defines:

1. How a pin is **expressed** and **stored**
2. **Precedence** between a global pin and any per-event pin
3. What happens when an event (or site) is **unpinned**
4. How a pin is **advanced** as an explicit operator action
5. How operators **inspect** the current pin

It implements the pin-surface design called for by ADR-001 and issue #464. It
does **not** introduce a runtime engine selector that chooses different code
builds per event inside one process (rejected in ADR-001 Option D).

---

## 2. Definitions

| Term | Meaning |
|---|---|
| **Core version** | An immutable product revision identified by exact semver tag `vMAJOR.MINOR.PATCH` on a git SHA (GitHub Release when cut). See ADR-001 and #458. |
| **Pin** | The exact core version a **deployment** (or, later, a named consumer site) is allowed to run in production. Always an exact tag — never a range (`^`, `~`, `latest`). |
| **Global pin** | The production pin for the whole deployment. In Phase A this is the single production pin for ConferenceOS. |
| **Per-event pin** | A pin scoped to one event **only when that event runs on its own deployment** (Phase B install-per-customer / multi-deploy). Not a code-selector on a shared process. |
| **Unpinned** | No explicit pin record beyond deploy-platform truth. Behavior is defined in §5. |
| **Advance / promote** | Operator-initiated change of the pin from tag A → tag B after gates (§6). |
| **Site** | An independent production deploy target (Vercel project + its database). Today: **N = 1**. Multiple `Event` rows in one DB are **not** multiple sites. |

---

## 3. Phases (aligned with ADR-001)

### Phase A — Single live deployment (current state)

| Concept | Mechanism |
|---|---|
| Core version | Annotated git tag `vX.Y.Z` on an immutable SHA |
| Global pin | Production runs the revision that production deploys from |
| Pin location (source of truth for *what is running*) | Deploy platform: Vercel production deployment SHA/ref for `conference-os-vercel` |
| Pin location (operator / release truth for *what we intend*) | `release` branch tip **and** matching `v*` tag, per `docs/RELEASING.md` |
| Per-event pin | **Not applicable.** All events on this deploy share the global pin. |
| Upgrade | Cut-release / promote: advance production pin deliberately (see §6) |

**Current reality (verified 2026-08-02):** Vercel’s Production Branch is
**`release`**. Merges to `main` deploy the Integration Preview; they do not
change the production pin. Only the authorized advancement of `release`
changes the production deployment, followed by tagging the verified SHA under
the process in `docs/RELEASING.md`.

**Do not invent a second source of truth.** Until multi-deploy exists:

- Candidate pins = git tags produced by the RELEASING cut-release path
- Running pin = Vercel production deployment (SHA) + last production tag
- `package.json` `version` stays in sync with the tag family (dev version may
  lead the last tag between cuts — operators read the **tag / deployment**, not
  an untagged `package.json` alone)

### Phase B — Multiple independent live deployments (N ≥ 2)

Triggered only when there are two or more independent production deploy targets
(separate Vercel projects and/or separate org installs — **not** two events in
one DB). See ADR-001 go criteria.

| Concept | Mechanism |
|---|---|
| Core version | Same exact git tag `vX.Y.Z` (publisher still monorepo RELEASING) |
| Pin per site | Each deployment pins **exactly one** tag |
| Pin location | (1) Deploy platform git ref for that project; (2) operator inventory of intended pin (this model + ops table — optional app/DB *display* field later) |
| Per-event pin | Only if “event site” ≡ its own deploy. Events that share a deploy still share that deploy’s pin. |
| Cutting a release | Publishes a candidate tag; **does not** force any site to upgrade |

### Phase C — Optional package extraction

Out of scope for this pin model. If extraction happens later, the pin unit
becomes the published package’s exact semver; policy in this doc is unchanged
(ADR-001 Phase C).

---

## 4. How a pin is expressed and stored

### 4.1 Expression (normative)

A pin value is always:

```text
vMAJOR.MINOR.PATCH
```

Examples: `v0.1.0`, `v0.2.3`. Invalid for production pins:

- Branch names alone (`main`, `release`) as the *recorded pin string* (branches
  are mutable; tags are the pin unit — branches are the *mechanism* that moves
  the deploy)
- Semver ranges or channels (`^0.2.0`, `latest`, `stable` as the pin itself)
- Floating SHAs without a tag (hotfixes must tag `vX.Y.(Z+1)` before they are
  considered a pin)

Channels (`stable` / `next`) may be used as operator vocabulary later (#462);
under the hood they resolve to an exact tag (ADR-001 Option C).

### 4.2 Storage by phase

| Layer | Phase A (N = 1) | Phase B (N ≥ 2) |
|---|---|---|
| **Deploy platform (running truth)** | Vercel production deployment for `conference-os-vercel` (git SHA / ref that built it) | Same, per Vercel project / install |
| **Git pin (intended production revision)** | `release` tip + annotated `v*` tag on that SHA | Per-site ref: tag checkout, or FF-only `release/<site>` that tracks a tag |
| **Human inventory (ops)** | This doc + last GitHub Release + Vercel UI | Shared ops inventory (sheet/issue/runbook table): `site → pinned tag → last promote → owner` |
| **App/DB field** | **Not required.** Optional later: read-only *display/audit* of running version — **must not select code** | Optional per-site record of intended pin for UI; deploy platform remains code selector |
| **Env stub (optional scaffolding)** | Document `CORE_VERSION=vX.Y.Z` as *declared* pin for ops scripts only after ADR acceptance; not a second deploy controller | Same, per deployment env |

**Who may change a pin**

Phase A (today's only deployment, the canonical ConferenceOS install):

| Actor | May change | How |
|---|---|---|
| Owner (Mark) / release owner | Yes | Promote / cut-release / hotfix per RELEASING + matrix (#465) |
| Automated agent | Only via reviewed PR + merge that deliberately advances the pin path; never silent Dependabot-style pin bumps to production | Claim + gates |
| Runtime app code | **Never** auto-advances production pin | — |

Phase B (ADR-001, accepted 2026-08-03): each install is customer-owned, so
"release owner" above is that customer (or their delegated operator) on
their own site — not Mark. ConferenceOS/Mark's authority is limited to which
tags get published upstream; a customer decides if and when to promote their
own install onto one.

**Audit trail of pin changes**

Phase A audit is git + Vercel history:

1. Annotated tag message and GitHub Release notes
2. Commits that moved `release`
3. Vercel deployment history (who promoted / which SHA went live)

Phase B adds: inventory row updates (who, when, fromTag → toTag, rehearsal
evidence link). Prefer appending to the inventory / release notes over silent
rewrites.

---

## 5. Global vs per-event: precedence and unpinned behavior

### 5.1 Near term (Phase A) — global only

```text
                    ┌─────────────────────────┐
                    │  Global (deployment) pin │
                    │  = production pin        │
                    └────────────┬────────────┘
                                 │
              ┌──────────────────┼──────────────────┐
              ▼                  ▼                  ▼
           Event A            Event B            Event C
         (same pin)         (same pin)         (same pin)
```

- There is **one** production pin for all events.
- A per-event “pin” in product UI or DB **must not** mean “run different code.”
  Product features that *defer upgrades for a single event’s content* (e.g.
  freeze messaging, feature flags) are **not** core version pins.
- **Unpinned event:** meaningless as a separate state — every event inherits the
  deployment pin. Operators always answer “what version is event X on?” with
  the global pin.

### 5.2 Phase B — per-site pin; events inherit their site

Precedence when both a global policy and a site pin exist:

| Level | Role | Wins when? |
|---|---|---|
| **Site pin** (per deployment) | Exact tag the site runs | **Always for that site’s process.** This is the effective production pin. |
| **Publisher “latest” / monorepo `release`** | Candidate stream of tags | Never forces a site. Informational only until that site promotes. |
| **Org/global default pin** (optional policy) | Default for *new* sites or “recommended” tag | Applies only when a site has **no** explicit pin yet (bootstrap). Does not override an existing site pin. |
| **Per-event pin inside one site** | Not used for code selection | Events on a site always share that site’s pin. |

**Precedence rule (normative):**

1. If the deployment has an **explicit site pin** → run that exact tag.
2. Else if an **org/global default pin** is configured for new installs → use it
   once at bootstrap, then treat it as the site pin.
3. Else → **do not deploy production** until a pin is set (fail closed for new
   Phase B sites). Phase A always has an implicit pin from the production
   deployment.

**Unpinned event (Phase B):**

- Event rows on a pinned site → inherit the **site pin** (not unpinned).
- A new site with no pin → blocked from production traffic until pinned
  (bootstrap checklist).
- Never fall through to `main` or `latest` for production.

### 5.3 Explicit non-goals

| Non-goal | Why |
|---|---|
| Per-event `engineVersion` selecting different App Router builds in one process | Rejected by ADR-001; Next.js single artifact |
| Multi-version Prisma schema in one database | Operationally hostile; install-per-DB instead |
| Auto-upgrade when a new monorepo tag is cut | Violates deliberate upgrade |
| Using `package.json` alone as production truth without tag/deploy alignment | Easy to desync; tags + Vercel win |

---

## 6. Deliberate pin advance (upgrade request path)

Upgrades are **never silent**. The operator path is:

```text
[candidate tag published]  ← RELEASING cut on monorepo (publisher)
        │
        ▼
[choose target: this site’s pin → vNEW]  ← human decision
        │
        ▼
[classify change + pass gating matrix]  ← #465
        │
        ▼
[staging rehearsal on nonprod]  ← #462 / F-44
        │
        ▼
[migration checklist if schema delta]  ← #460 / #89
        │
        ▼
[freeze-window check]
        │     └── live event + non-hotfix → STOP or schedule after freeze
        ▼
[advance pin / deploy]
        │
        ▼
[verify + keep previous tag ready for rollback]
```

### 6.1 Phase A concrete actions

| Intent | Action |
|---|---|
| Normal upgrade | FF `release` to reviewed SHA → Vercel deploys `release` → verify exact SHA → tag `vX.Y.Z` |
| Hotfix | Branch from pinned tag → patch → merge to `release` → verify → tag patch → forward-port `main` |
| Rollback | Promote the previous Vercel deployment (preferred instant path), with branch/tag reconciliation per RELEASING |

Full commands: [`docs/RELEASING.md`](../RELEASING.md). Hotfix vs promote decisions
integrate with **mercury-fixes** (triage against `release` / latest `v0.x` tag);
this pin model does not replace that triage.

### 6.2 What “request an upgrade” means for operators

Minimum operator-visible workflow (even before any admin UI):

1. **Read current pin** (§7)
2. **Select candidate** tag from GitHub Releases / changelog (#458)
3. **Open or use a tracked promote task** (issue/PR) naming `fromTag` → `toTag`
4. **Rehearse** on Preview / nonprod (`the nonproduction resource named in the committed install map`)
5. **Pass gates** ([release-gating-matrix.md](./release-gating-matrix.md))
6. **Execute promote** (git/Vercel only — no silent background job)
7. **Record** new pin in release notes / inventory
8. **Verify** production; leave previous tag one promote away

---

## 7. Operator-visible “current pin”

### 7.1 Phase A — how to read the pin (no new code required)

| Question | Where to look |
|---|---|
| What tag do we *call* production? | Latest GitHub Release / `git describe --tags` on the production SHA; annotated tags from cut-release |
| What SHA is *running*? | Vercel → `conference-os-vercel` → Production deployment → source SHA |
| Does tag match running SHA? | `git rev-parse vX.Y.Z` == deployment SHA (must match after a clean cut) |
| What is on `release`? | `git rev-parse origin/release` (the Production source pointer; reconcile any divergence from the deployed SHA before continuing) |
| package.json version | Sync target for the next cut; **secondary** to tag + deployment |

Documented interim answer for single-deploy:

> **Current production pin = last deliberately cut `v*` tag whose SHA is the
> Vercel production deployment** (or, if prod advanced without a tag, the
> running SHA is truth and a tag must be applied before the next formal
> release — do not leave production untagged).

### 7.2 `/api/status` `version` vs recorded pin (explicit)

`GET /api/status` exposes a `version` field via `resolveStatusVersion()` in
`src/lib/status.ts`. That value is the **actual deployed short SHA**
(`VERCEL_GIT_COMMIT_SHA`, first 7 chars), falling back to
`npm_package_version` only when the git SHA env is absent (local dev).

It is **not** the deliberately recorded pin:

| Surface | Meaning |
|---|---|
| `/api/status` → `version` | What is running **now** (deploy platform truth) |
| `release` / `v*` tag (Phase A) or `<install>/release` pin branch (Phase B) | What operators **intend** production to run |
| Optional `CORE_VERSION=vX.Y.Z` env | Declared pin for ops scripts to *echo* — never selects code, never replaces the git pin |

Operators should treat a mismatch between pin branch tip and `/api/status`
version as a deploy/pin drift signal, not as two names for the same field.
Scaffolding and promote dry-run: [tenant-upgrade-pipeline.md](../runbooks/tenant-upgrade-pipeline.md) (#1090).

### 7.3 Scaffolding after ADR acceptance (#1090)

Prefer in order (least invasive first):

1. Ops inventory markdown/table under `docs/release-architecture/` or runbook — the sample shape is in [pinned-install-promotion.md](../runbooks/pinned-install-promotion.md). Live project ids stay in the committed install map, not in that file. A missing map does not mean there are no installs.
2. Documented env `CORE_VERSION` for scripts that *echo* the declared pin — convention only; not wired as a deploy controller
3. Optional admin “About / version” read of build-time `CORE_VERSION` or git SHA — **not required**; `/api/status` already exposes deployed SHA (see §7.2)
4. Optional DB *audit* row of pin changes — **never** a code selector; still future

Any schema for pin history requires the migration checklist (#460) and
schema / Tier C review ([release-gating-matrix.md](./release-gating-matrix.md)).

---

## 8. Relationship to multi-event product features

ConferenceOS already multi-homes many events in one org deploy. That remains
correct:

- Shared pin and shared schema for all events on the install
- Event-week **freeze** is a process control on *pin advances*, not a per-event
  engine version
- If a second organization needs independent upgrade schedule → **second
  install** (Phase B), not per-event code selection (issue #4 direction;
  ADR-001 multi-tenant rearchitecture is **out** of #293)

---

## 9. Acceptance mapping (issue #464)

| Criterion | Where satisfied |
|---|---|
| Pin model covering global vs per-event for the near term | §3–§5 (Phase A global only; Phase B per-site) |
| Explicit upgrade = deliberate action | §6 |
| Operator-visible current pin | §7 |
| Interim single-deploy maps to `release` + `v*` tags | §3 Phase A, §4.2 — no second SoT |
| cos-review if schema/deploy contracts change | Docs only in this delivery; matrix in #465 |

---

## 10. Cross-links

| Doc | Role |
|---|---|
| [ADR-001](../adr/001-core-as-versioned-dependency.md) | Decision: git-tag pin; reject engine-version; extract later |
| [RELEASING.md](../RELEASING.md) | Cut-release, hotfix, freeze, rollback commands |
| [DEPLOYMENT.md](../DEPLOYMENT.md) | Canonical Vercel project + Neon scopes |
| [release-gating-matrix.md](./release-gating-matrix.md) | What gates a pin advance (#465) |
| [reference-implementation-plan.md](./reference-implementation-plan.md) | Prove pin + upgrade on one site (#466) |
| Epic [#293](https://github.com/The-AIE/conference-os/issues/293) | Parent acceptance criteria |

### Sibling design issues (same epic)

| Issue | Topic |
|---|---|
| #455 | Packaging ADR (this model assumes it) |
| #456 | Core package boundary inventory |
| #458 | Versioning + changelog (valid pin strings / risk labels) |
| #460 | Migration safety checklist |
| #462 | Staged promote pipeline (rehearsal → promote → rollback) |
| #465 | Release gating matrix |
| #466 | Reference implementation |
