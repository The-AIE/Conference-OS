# Core package boundary: platform core vs event-site surface

| Field | Value |
|---|---|
| **Status** | Draft inventory (docs only — no extraction) |
| **Date** | 2026-07-23 |
| **Issue** | [#456](https://github.com/theaie/conference-os/issues/456) |
| **Parent epic** | [#293](https://github.com/theaie/conference-os/issues/293) — release architecture |
| **Depends on** | [ADR-001](../adr/001-core-as-versioned-dependency.md) (#455) for *how* pins are consumed |
| **Companion** | [Versioning + changelog scheme](./versioning-and-changelog.md) (#458) |
| **Does not** | Publish a package, move trees, change imports, or edit schema |

---

## Purpose

ConferenceOS is a **single monorepo Next.js app** today: one code revision, one
Prisma schema, one production deploy pin (git tag / `release` branch — see
ADR-001 Phase A). Live event safety still needs a **declared line** between:

1. **Platform core** — everything a live site must pin and upgrade deliberately.
2. **Event-site / deployment surface** — branding, content, deploy config, and
   per-event data that may change without a core bump.

This document is an **inventory of what actually exists in the tree**, not a
generic template. Extraction (ADR-001 Phase C) is out of scope until go criteria
in ADR-001 are green. Until then, **core version = monorepo semver tag**
(`vX.Y.Z`); the boundary is a *design map* so future moves are mechanical.

---

## One-line rule

| Side | Meaning |
|---|---|
| **Core** | Domain engines, authz, schema/migrations, shared services/UI primitives, App Router *frameworks* that every install needs. Ships only as a versioned pin. |
| **Event-site surface** | Org/event branding, marketing copy, static assets, seed/import scripts for a named conference, env/deploy values, and DB *rows* (not models). May change without advancing the pin when they live as data/config — not when they are hard-coded in source. |
| **Gray zone** | Modules that mix both; listed with an explicit promote/split plan. |

**Hard truth today:** almost all “event-site” content that looks custom is still
**in the monorepo source** (e.g. All Things AI homepage copy). Changing it
requires a deploy of the same pin unit as core. The boundary below names what
*belongs* on each side so Phase B/C can move event-site content out of the pin
without guessing.

---

## Boundary rules (normative)

### Import / dependency direction

```text
event-site surface  ──may import──▶  core public surface
core                ──must not──▶    event-site surface
core internal       ──may import──▶  other core internal
app routes          ──may import──▶  core public + local route helpers
```

| Rule | Detail |
|---|---|
| **Event-site → core** | Allowed. Pages, themes, seed scripts, and deploy glue call domain libs, services, and shared UI. |
| **Core → event-site** | **Forbidden.** Core must not import ATA logos, past-speaker rosters, homepage marketing FAQ, org-specific seed JSON, or deploy-only env defaults that encode one brand. |
| **Core public vs internal** | Until package extraction: treat `src/lib/**` pure helpers + `src/lib/services/**` + stable Zod contracts as the *intended* public surface; route files and `*.runner.ts` / generated barrels are consumers, not publishers. |
| **App Router routes** | `src/app/**` is **consumer shell** (core-owned *framework* + event-site *content*). A route may be core (generic registration flow) while its default copy/assets are event-site. |
| **Generated code** | `src/app/(admin)/organizer/_nav/generated.ts`, `src/lib/reports/generated/**` are **core build artifacts** produced by `npm run gen:nav` / `gen:reports` — not hand-edited event-site. |

### Schema and migration ownership

| Asset | Owner | Notes |
|---|---|---|
| `prisma/schema.prisma` | **Core** | Single product schema (~108 models). Additive-only discipline during live events (`docs/RELEASING.md`, #89). |
| `prisma/migrations/**` | **Core** | Applied per install DB on pin advance via `scripts/build.mjs` + `prisma migrate deploy`. |
| Event/Ticket/Session/… **rows** | **Event-site / ops data** | Not versioned with core semver; restored via seed/import/backup, not by pinning an older tag. |
| `prisma/seed.ts`, `prisma/seed-data/**` | **Gray → event-site** | Seed *runners* may stay in repo as core tooling; **payloads** (past events, 2026 sessions/speakers) are event-site content. |
| Destructive / multi-version schema in one DB | **Rejected** | ADR-001 Option D; install-per-DB only. |

Ties to migration safety checklist sibling (**#460**) and prod history (**#89**): advancing a pin that includes schema runs the additive guard; rolling back code is safe only because migrations stay additive.

### What may change without a core bump

| Change | Needs core pin bump? |
|---|---|
| Edit Event row / `EventPageConfig` / theme colors in DB | No |
| Toggle `Event.features` flags in organizer UI | No |
| Replace Vercel env values (keys, URLs) | No (ops; document in release notes if behavior changes) |
| Change hard-coded homepage FAQ in `src/app/page.tsx` | **Yes** (source is still in the pin unit) |
| Add Prisma model / migration | **Yes** (schema-touching core) |
| Fix pure domain bug in `src/lib/*-core.ts` | **Yes** (patch of core) |

---

## Inventory: platform core (versioned pin)

These paths are **core** under Phase A/B: they ship with every live pin and must
remain ABI-stable enough that a pinned site can run without pulling `main`.

### Data plane

| Path | Role |
|---|---|
| `prisma/schema.prisma` | Full domain model (Event, Registration, Ticket*, Cfp*, Session*, Sponsor*, Broadcast*, Volunteer*, Expense*, integrations, legal, karma, etc.) |
| `prisma/migrations/**` | Versioned SQL history; production applies via guarded migrate deploy |
| `src/lib/db.ts`, `src/lib/database-url.ts` | Prisma client + URL helpers |

### Domain libraries (`src/lib/`)

Roughly **155 top-level modules** plus subpackages. Core by domain:

| Domain | Representative paths |
|---|---|
| **Auth / access** | `auth.ts`, `authz.ts`, `api-auth.ts`, `api-keys.ts`, `access-token.ts`, `middleware` consumers, `setup/admin-claim.ts`, `cfp-reviewer-access.ts`, `cfp-reviewer-invite.ts`, `workshop-access*.ts` |
| **Registration / tickets / money** | `ticketing-*.ts`, `ticket-price.ts`, `ticket-role.ts`, `ticket-transfer.ts`, `group-registration.ts`, `public-tickets.ts`, `registration-*.ts`, `scholarship-*.ts`, `stripe.ts`, `stripe-mode.ts`, `invoice-pdf.ts`, `sponsor-comp-*.ts` |
| **Schedule / CFP / speakers** | `schedule-*.ts`, `cfp-*.ts`, `public-speaker-session.ts`, `speaker-directory.ts`, `speaker-share.ts`, `session-*.ts`, `track-management.ts`, `my-agenda.ts` |
| **Check-in / day-of** | `checkin-contract.ts`, `checkin-reconciliation.ts`, `checkin-staff-actions.ts`, `offline-checkin-queue.ts` |
| **Sponsorship / venue** | `sponsorship-effective-benefits.ts`, `public-sponsor-booth.ts`, `prospectus-pdf.ts`, `venue-booth-layout.ts`, `services/sponsorship.ts`, `services/venue-booth-layout.ts` |
| **Comms / ESP / push** | `broadcasts.ts`, `broadcast-recipients.ts`, `resend.ts`, `esp/**`, `comm-preferences.ts`, `message-safety.ts`, `web-push.ts`, `push-subscriptions.ts`, `twilio.ts`, `morning-brief*.ts`, `session-reminders*.ts` |
| **CRM / directory / search** | `crm/**`, `directory*.ts`, `search/**`, `segments.ts`, `moderation.ts` |
| **Reports** | `reports/**` (definition, registry, runners, generated catalog) |
| **Promotions engine** | `promotions/**` (channels, UTM, package, skills) — engine is core; creative *content* is data |
| **Integrations** | `integrations/**`, `meetup.ts`, `slack` via integrations |
| **Legal / compliance** | `legal/**`, `data-subject-rights.ts` |
| **Agent / MCP / API surface** | `agent.ts`, `agent-guardrails.ts`, `mcp-*.ts`, REST contracts under `src/app/api/v1/**` |
| **Feature / page engines** | `event-features.ts` (flag **keys** + parsers), `event-page-config.ts` (resolver + defaults), `event-type.ts`, `event-metadata.ts` |
| **Theme engine** | `theme.ts` (font catalog, hex helpers, contrast) — **engine** is core; chosen colors live on Event / config rows |
| **UI primitives** | `src/components/ui/**`, organizer chrome (`src/components/organizer/**`), shared form/help widgets that are not brand-specific |
| **Pure `*-core` helpers** | See [Named `*-core.ts` modules](#named--corets-modules) — already extracted pure logic, still *inside* monorepo core |
| **Services layer** | `src/lib/services/*` (expenses, revenue-dashboard, sponsorship, venue-booth-layout) — intended write path for multi-door access |
| **Jobs** | `src/inngest/**` + `src/app/api/inngest/route.ts` |

### App frameworks (core-owned routes)

| Path | Why core |
|---|---|
| `src/app/(admin)/organizer/**` | Organizer product surface; nav auto-discovered via `*.nav.ts` |
| `src/app/(public)/events/[eventSlug]/**` | Generic public event shell (register, schedule, CFP, sponsors, check-in, portals, …) |
| `src/app/(public)/{checkin,speaker,sponsor,reviewer,promoter,reports,...}/**` | Role portals |
| `src/app/api/**` | Checkout, webhooks, v1 API, integrations, health, MCP, etc. |
| `src/app/sign-in/**`, `sign-up/**`, `setup/**`, `unauthorized/**` | Platform auth/bootstrap |
| `src/middleware.ts` | Auth routing, referral cookie, demo guards |
| `src/components/**` (non-brand) | Shared widgets (search, messaging editor, PWA, analytics, …) |

### Platform tooling (core)

| Path | Role |
|---|---|
| `scripts/build.mjs`, `schema-diff-guard.mjs`, `retry-transient-database.mjs` | Deploy-time migration guard (#89) |
| `scripts/gen-organizer-nav.mjs`, `gen-report-registry.mjs` | Discovery codegen |
| `scripts/add-copyright-headers.mjs`, `check-dco.mjs`, `check-active-work.mjs`, `security-gate.sh`, `audit-check.mjs` | Repo governance |
| `scripts/bootstrap.ts` | Install bootstrap |
| `tests/unit/**`, `tests/e2e/**`, `tests/load/**`, `tests/spec/**` | Core quality gates |
| `.github/workflows/*` | CI, security gate, release tag → GitHub Release |
| `docs/RELEASING.md`, `docs/DEPLOYMENT.md`, this directory | Operator contracts |

---

## Inventory: event-site / deployment surface

What **should** be free to change without a core bump — and what in the tree
already is (or is only pretending to be) event-site.

### Data and config (true event-site today)

| Surface | Where it lives | Notes |
|---|---|---|
| Event identity, dates, venue, status | `Event` (+ Venue/Room) rows | Multi-event single deploy (Phase A) |
| Landing page copy/sections | `EventPageConfig` rows + `event-page-config` resolver | Organizer-editable |
| Theme colors / fonts choice | Event theme fields + `theme.ts` engine | Values = event-site; engine = core |
| Feature exposure | `Event.features` JSON | Flag *keys* catalog is core |
| Tickets, sessions, sponsors, CFP, … | Domain rows | Content, not package |
| Secrets / service keys | Vercel env (Clerk, Stripe, Resend, Twilio, Neon, …) | Per deploy; never in core source |
| Deploy target pin | `release` / exact `vX.Y.Z` (ADR-001) | Ops inventory later (#464) |

### Hard-coded All Things AI / first-tenant surface (in-repo but event-site *by ownership*)

These files implement **one org’s marketing site and content** inside the
monorepo. They ship with core today; boundary says they **belong** on the
event-site side and should not be imported by domain engines.

| Path | What it is |
|---|---|
| `src/app/page.tsx` | Homepage: explicit port of allthingsai.org copy, FAQ, stats, “Produced by” ATO badge |
| `src/lib/brand.ts` | `ATA_LOGO_URL` CloudFront wordmark |
| `src/lib/past-speakers-data.ts` | Ported 2025/2026 speaker roster (~127), not DB-native |
| `src/lib/company-logos.ts` | Curated company→domain map for marquee (Clearbit disabled) |
| `src/lib/content-voice.ts` + `promotions/prohibited-words.ts` / `voice-profile.ts` | AIE Network editorial voice — org style guide embedded in product |
| `src/components/past-speakers.tsx`, `company-marquee.tsx`, `space-hero-bg.tsx`, `space-background.tsx` | Homepage-oriented presentation |
| `src/app/ata-fonts.css`, `public/fonts/**`, `public/hero-space-bg*.webp` | Brand typography and hero art |
| `public/sponsors/allthingsopen.svg`, `public/sponsors/aie-network-white.svg` | First-tenant partner marks |
| `public/venues/raleigh-convention-center/**` | Venue floor assets for a specific venue |
| `src/app/globals.css` (brand tokens) | Shared app chrome heavily tuned to ATA dark space aesthetic |

### Event-specific scripts and seed payloads

| Path | Classification |
|---|---|
| `scripts/import-all-things-ai-2027-*.mjs`, `import-ata-2026-*.mjs`, `ata-2026-mapping.mjs`, `extract-ata-2026-source.mjs`, `configure-all-things-ai-2027-*.mjs`, `import-2026-tracks-to-2027.mjs`, `import-past-events.mjs` | **Event-site ops** — first-tenant ETL |
| `scripts/seed-ai-space-jam*.ts` | **Demo/event-site** fixture content |
| `scripts/seed-demo.ts`, `seed-expenses.ts`, `seed-prospectus.ts` | Dev/demo fixtures (platform tooling shape, event-site payloads) |
| `prisma/seed-data/past-events.json`, `sessions-2026.json`, `speakers-2026.json` | **Event-site content** shipped in repo |
| `prisma/seed.ts` | Mixed: core seeder *framework* + first-tenant defaults |

### Deploy / install surface

| Path | Classification |
|---|---|
| `vercel.json` | Deploy contract (build command, crons) — **core packaging** of the app, but values are per-project |
| Env scopes (Production vs nonprod Neon, Clerk, Stripe) | **Deployment surface** — see `docs/DEPLOYMENT.md` |
| `public/manifest.webmanifest`, `public/icons/**`, `public/sw.js` | PWA shell — mostly core; names/icons may become per-site |

---

## Named `*-core.ts` modules

Existing pure helpers (issue text called these out as a starting inventory). They
are **already “core-shaped”** (no Prisma, reusable math/validators) but **do not
define the package boundary alone** — most domain logic still lives in
non-`*-core` server modules.

| File | Responsibility |
|---|---|
| `src/lib/community-partners-core.ts` | Free Community Partner tier + affiliate quota markers |
| `src/lib/expenses-core.ts` | Expense/P&L math (integer cents) |
| `src/lib/revenue-dashboard-core.ts` | Revenue vs plan vs target math |
| `src/lib/vendors-core.ts` | Vendor form/money helpers |
| `src/lib/volunteers-core.ts` | Volunteer signup status / capacity helpers |
| `src/lib/offsite-events-core.ts` | Offsite event form parse + maps URL helpers |
| `src/lib/referral-core.ts` | Referral cookie names + edge-safe helpers |
| `src/lib/crm/local-core.ts` | CRM subject kinds, stages, timeline merge (Prisma-free) |
| `src/lib/session-images/catalog-core.ts` | Session image catalog pure helpers |

**Pattern to keep:** `foo-core.ts` = pure; `foo.ts` / `services/foo.ts` = DB and
auth. When extraction happens, pure modules move first; server modules follow
behind a stable public export map.

---

## Modules that straddle the boundary (must move or split)

These are the highest-value cleanup targets before any Phase C extraction.

| Module / area | Why it straddles | What would have to move |
|---|---|---|
| **`src/app/page.tsx` + homepage components** | Platform root route *is* the ATA marketing site | Split: generic multi-event marketing shell (core) vs org copy/assets/FAQ (event-site package or CMS/DB). Until then treat homepage as first-tenant overlay. |
| **`src/lib/brand.ts`** | Hard-coded ATA logo URL imported by core-ish UI | Replace with Event/org branding fields + optional install-level brand config; delete constant from core imports. |
| **`src/lib/past-speakers-data.ts`** | Large static roster in lib/ | Event-site data file, CMS, or `Event` history import — not importable from domain engines. |
| **`src/lib/company-logos.ts`** | Curated first-tenant company list | Same: data/config, not domain. |
| **`src/lib/content-voice.ts` / promotions voice** | Product feature + AIE style guide fused | Core: generic prohibited-word *engine*; event-site: word list + voice profile per install. |
| **`src/lib/homepage-data.ts`** | Generic Prisma loaders for “published events” (core) used only by ATA homepage | Keep loaders as core API; stop coupling them to brand-specific presentation. |
| **`src/lib/theme.ts` + Event theme fields** | Engine is core; defaults and ATA CSS variables live in globals | Keep engine; move default palette / font choice to install or Event config. |
| **`src/lib/event-page-config.ts`** | Default section order and labels are product defaults (core); hero copy is event-site | Already mostly correct — ensure defaults stay generic (no ATA strings). |
| **`prisma/seed.ts` + `seed-data/**`** | Seeder harness vs ATA JSON | Split harness (core scripts) from tenant JSON (event-site / private ops repo). |
| **`scripts/import-*ata*` / `configure-all-things-ai-*`** | Live next to platform scripts | Relocate to ops/runbook repo or `scripts/tenants/all-things-ai/` and document as non-core. |
| **`public/hero-space-bg*` / venue images / partner SVGs** | Static brand assets in app `public/` | Per-site asset bucket or `public/tenants/<slug>/`. |
| **`src/app/globals.css` + `ata-fonts.css`** | Global design system tuned to one brand | Core design tokens (neutral) + event-site theme CSS variables injected from config. |
| **ESP providers under `src/lib/esp/providers/*`** | Provider adapters are core; Beehiiv attendance maps may encode event-specific virtual session IDs | Keep adapters core; store event maps in DB (`EventIntegration` / config), not modules. |
| **`src/lib/promotions/channels/**`** | Channel implementations = core; ad account IDs / creative = site | Credentials and campaign content stay in env + DB. |
| **Demo mode (`demo-mode*.ts`, demo seeds)** | Platform capability with fixture brand content | Keep demo *switch* in core; fixture narrative as optional seed pack. |

### Import violations to ban as the boundary hardens

1. Domain engines (`ticketing-*`, `schedule-*`, `authz`, services) importing
   `@/lib/brand`, `past-speakers-data`, or homepage-only components.
2. Prisma schema or migrations encoding a single tenant’s marketing strings as
   required defaults.
3. Core tests depending on ATA-specific seed JSON (prefer synthetic fixtures).

---

## Shared but not yet core (promote later)

| Item | Why gray | Promote when |
|---|---|---|
| Full `src/app/**` as a library | Next.js App Router does not extract cleanly as npm (ADR-001) | Phase C only if multi-repo shells exist |
| Report definitions `reports/definitions/*` | Product surface; auto-discovered | Stay in monorepo core; version with pin |
| Organizer `*.nav.ts` tabs | Same | Stay core |
| MCP tool surface | Agent-native pillar; authz still maturing | Pin with core; document ACL as public API |
| Inngest function set | Coupled to deploy | Core pin; per-site enable via env/flags |
| Help content `help-content.ts` / `src/app/help/**` | Product docs vs org runbooks | Split user docs (core) vs org playbooks (event-site) later |
| `src/lib/services/*` coverage | Architecture goal is “all writes via services”; many routes still call Prisma | Promote remaining writes before multi-door stability claims |

---

## Non-goals (explicit)

Do **not** use this inventory as permission to:

1. Publish `@conference-os/core` or split the monorepo (ADR-001 Phase C go criteria).
2. Rewrite the import graph in this PR / wave.
3. Introduce multi-tenant engine-version selection per Event (ADR-001 Option D rejected).
4. Fork schema per event site inside one database.
5. Auto-upgrade live pins to `main` / `latest`.
6. Treat `*-core.ts` filename alone as the package boundary.
7. Move files “for cleanliness” without a consumer that needs the split.

---

## Relationship to packaging phases (ADR-001)

| Phase | What this boundary means in practice |
|---|---|
| **A — N = 1** | Entire monorepo tag is the pin. Boundary is documentation + review checklist for new PRs (“does this hard-code a tenant?”). |
| **B — N ≥ 2** | Same monorepo tags; each deploy pins a tag. Event-site *data* and env differ; hard-coded ATA modules still force either shared branding or a later extract. |
| **C — package extract** | Only after #456 (this doc) accepted, #458 versioning live, and ≥2 real deploys: extract core public surface; leave event-site shell + assets per install. |

---

## Review checklist for future PRs

- [ ] New domain logic lands under `src/lib/` (prefer pure `*-core` + service), not only in a route file.
- [ ] No new imports from brand/homepage/seed-data into domain engines.
- [ ] Schema changes are additive; ownership remains core migrations.
- [ ] Tenant-specific copy/assets go in DB, config, or a clearly named event-site path — not silent globals.
- [ ] Release notes use upgrade-risk tags from [versioning-and-changelog.md](./versioning-and-changelog.md) when the change crosses the pin boundary.

---

## Acceptance mapping (#456)

| Criterion | Where satisfied |
|---|---|
| Written boundary inventory | Sections above (core / event-site / gray / straddle) with **actual paths** |
| Import/dependency rules | [Boundary rules](#boundary-rules-normative) |
| Schema/migration ownership | [Schema and migration ownership](#schema-and-migration-ownership) |
| Non-goals + gray zone | [Non-goals](#non-goals-explicit), [Shared but not yet core](#shared-but-not-yet-core-promote-later), straddle table |
| Architecture constraint | Yes — cos-review recommended with epic #293 / ADR-001 |

---

## See also

- Epic [#293](https://github.com/theaie/conference-os/issues/293)
- [ADR-001: Core as versioned dependency](../adr/001-core-as-versioned-dependency.md)
- [Versioning + changelog scheme](./versioning-and-changelog.md) (#458)
- [RELEASING.md](../RELEASING.md) — single-deploy cut/hotfix/freeze (Phase A)
- Migration safety sibling **#460**, pin inventory **#464**, promote pipeline **#462**
