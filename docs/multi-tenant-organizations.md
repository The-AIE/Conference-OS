# Design: Sub-accounts / multi-tenant organizations

| Field | Value |
|---|---|
| Issue | [#4](https://github.com/The-AIE/conference-os/issues/4) |
| Status | **Design only — do not implement** |
| Decision class | Tier C (architecture; needs Mark review before any schema) |
| Date | 2026-07-23 |
| Author | design pass against `main` (issue-4 claim) |
| Product claim | One organization with multiple events — **not** multi-tenant SaaS ([`PRODUCT-POSITIONING.md`](./PRODUCT-POSITIONING.md)) |

This document is the plan for a **future, carefully reviewed** multi-tenancy effort. It does **not** authorize schema changes, auth rewrites, or data isolation work. Full implementation requires a scoped follow-up plan reviewed by **Mark** before any large schema or shared-prod changes.

---

## 1. Problem statement

Swoogo sells a **Sub-accounts** add-on: keep data and events separated across teams, regions, or customers. ConferenceOS today is **multi-event, single-org**:

- Many `Event` rows in one Postgres database (Neon).
- One implicit organization (the installer — for example Example Conf).
- One Clerk application; organizer power is a **global** `publicMetadata.role === "admin"` (see `src/lib/auth.ts`), not org-scoped membership.
- Planned `OrgSettings` singleton (schema-delta §O; first-run setup tracked as #28) is **one row for the whole install**, not one row per tenant.
- Install contract (`.env.example` + `npm run bootstrap` + [`runbooks/production-setup.md`](./runbooks/production-setup.md)) assumes **one deploy = one organization**.

If ConferenceOS is ever offered to **other** conference organizers (hosted multi-customer product, or even a shared install for independent brands), **tenant isolation** becomes the architecture question. Until a second real organization needs hosted multi-tenancy, speculative isolation is high-risk and low-value.

---

## 2. Vocabulary (what “sub-account / multi-tenant” means here)

Avoid conflating three different “org” concepts already in the product:

| Term | Meaning today | Multi-tenant target |
|---|---|---|
| **Install / deployment** | One Vercel project + one Neon DB + one Clerk app + one env bundle | Still valid as the primary isolation model |
| **Organization (tenant)** | Implicit singleton; `OrgSettings` planned as singleton | First-class `Organization` (or reuse/extend `OrgSettings`) with many events |
| **Event** | First-class conference; almost all operational data hangs off `eventId` | Stays event-scoped; gains `organizationId` (or equivalent) |
| **AffiliateOrganization** | Scholarship partner **within** an event (`eventId` FK) | **Not** a tenant; rename/docs only if confusion grows |
| **Attendee “organization”** | Free-text employer on registration / CFP | **Not** a tenant |
| **Clerk Organization** | Not used today | Optional identity layer if true multi-tenant is chosen |

**Swoogo-style sub-account** in our terms = a **tenant** that owns a set of events and staff, with hard isolation of PII, payments metadata, messaging, API keys, and admin UI from other tenants on the same deploy.

**Install-per-org** = each customer gets their own deploy (own DB, own Clerk, own Stripe, own secrets). Isolation is **infrastructure**, not application row-level security. **This is the current and recommended model.**

---

## 3. Current data model (isolation reality)

### 3.1 What is already event-scoped (good bones)

Most operational models take `eventId` (or hang off a model that does): registrations, tickets, sessions, sponsors, CFP, broadcasts, expenses, volunteers, integrations, etc. Public routes are typically `/events/[eventSlug]/…`. Organizer mutations usually resolve an event then act.

That means **event-level** isolation patterns already exist in places. They are **not** tenant isolation: any `admin` can see every event, and many list queries are unscoped beyond “is admin.”

### 3.2 What is install-global (tenant-blind)

These have no organization boundary today and would **leak across tenants** if two customers shared one DB without redesign:

| Surface | Why it matters |
|---|---|
| `UserProfile` (`clerkUserId` unique global) | Shared profile across all events/tenants |
| Clerk `publicMetadata.role` | Single global role; `admin` is install-wide superuser |
| `Venue` / rooms | Shared inventory across events; no org owner |
| `MeetupEvent`, homepage `NewsletterSubscriber` | Platform/community lists |
| `ApiKey` with nullable `eventId` | Can be install-wide |
| `AuditLog`, `DomainEvent` (nullable event), `BugReport`, `EulaAcceptance` | Cross-cutting; partial or no event scope |
| Karma / badges (`Badge`, ledger with optional `eventId`) | Can span install |
| `DataSubjectRequest` (optional event) | GDPR tooling may span “the org” |
| Integrations env (`STRIPE_*`, `TWILIO_*`, `RESEND_*`, `CLERK_*`) | One set of secrets per deploy |
| `Event.slug` **globally unique** | Collision across brands on a shared install |
| Search / reports / health that call `findMany` after `requireAdmin` | Admin sees the whole database |

### 3.3 Auth model today

```
Clerk user → publicMetadata.role ∈ { admin, speaker, sponsor, attendee, reviewer, promoter, checkin }
requireAdmin() → role === "admin"  // entire install
requireRole(X) → role === X OR admin
```

There is no `organizationId` on the session, no membership table, and no “switch org” UX. Demo mode (`Event.demoMode` + cookie) is a **read-only preview** path, not multi-tenancy.

Schema-delta §P describes a future `EventRole` grid (per-event OWNER|ADMIN|STAFF|…). That is **event RBAC**, still one org. Useful precursor to multi-tenant, but not a substitute for tenant isolation.

### 3.4 Product and legal posture

- Positioning: “one organization with multiple events”; do not call the product multi-tenant SaaS.
- Open source (AGPL) install / operator terms / bootstrap path is the supported way a second org runs the software: **their own install**, not a row in our DB.
- Production schema deploys serialize through guarded Vercel builds (`docs/DEPLOYMENT.md`). A tenancy migration is a **prod schema event** and must not ship unsupervised.

---

## 4. Options

### Option A — Install-per-org (status quo; **recommended**)

**How it works:** Customer N gets clone/deploy of ConferenceOS with their own Neon, Clerk, Stripe, Resend/Twilio, domains, and bootstrap. Data never coexists with customer M.

| Pros | Cons |
|---|---|
| Isolation is OS/cloud-level (blast radius = one customer) | Ops cost scales with customers (N deploys) |
| Matches install contract and agent-native bootstrap story | No cross-org marketplace / shared platform features |
| Zero shared-schema RLS footguns | “Sub-accounts inside one brand” (regions/teams) still need process, not product |
| Aligns with current auth and env secrets | Hosted SaaS pricing/packaging later needs a different product |

**When this is enough**

- Self-hosted or single-tenant hosted for a second organizer.
- Agencies that can run one install per client.
- Internal multi-event use (several years, dinners, cohorts) — already supported via `Event`.

### Option B — True multi-tenant (shared deploy, row-level tenants)

**How it works:** One app, many `Organization` rows; every sensitive row carries `organizationId` (directly or via `Event.organizationId`); auth resolves membership; every query and job is tenant-scoped.

| Pros | Cons |
|---|---|
| Swoogo-like sub-accounts / B2B SaaS packaging | Touches **auth, most models, jobs, webhooks, search, exports, MCP** |
| One ops plane for many small customers | Isolation bugs are **security incidents** (IDOR, wrong Stripe account, cross-tenant SMS) |
| Shared platform marketing site possible | Migration of a live install's data + secrets model |
| | Clerk Organizations (or equivalent) + billing + onboarding product work |

### Option C — Soft multi-tenant (org model without enforcement)

Add `Organization` / stamp `organizationId` but leave queries and admin global “until later.”

**Rejected as a shippable intermediate.** Unenforced tenancy fields create a false sense of security, invite half-migrated code, and still burn a schema claim on the hottest file in the repo. Prefer pure design (this doc) until Option B is intentionally funded.

### Option D — Hierarchical sub-accounts under one customer

Parent org → child “sub-accounts” (region/team) sharing billing but separating events/staff.

**Defer.** Only relevant after Option B exists for a paying multi-team customer. Model as nested `Organization.parentId` or `OrgUnit` later; do not design for it now.

---

## 5. Recommendation

**Stay on Option A (install-per-customer, customer-owned — ADR-001, accepted
2026-08-03) until a second real organization wants *hosted multi-tenant* on
the same deployment.**

Rationale:

1. Issue #4 itself: *“Tier C decision. Do not build speculatively.”*
2. Product positioning already forbids multi-tenant SaaS claims.
3. The install contract **is** multi-tenancy for open install / second customer: separate DB + Clerk + secrets.
4. Multi-event is already solved; most “we need another org” pain is actually another **event** or another **deploy**.
5. True multi-tenant is a large architectural change against a shared production schema — unsuitable for unsupervised agent PRs.

**Revisit Option B only when all of the following are true:**

1. A named second (or Nth) customer needs **shared hosted** isolation, not their own install.
2. Mark has approved budget for a multi-PR program (not a single mega-PR).
3. Authz spine / event RBAC precursors are stable enough to extend (related work: authorize matrix, EventRole ideas).
4. Prod migration path is `migrate deploy` with tested rollback (see risks register / #89 lineage), not ad-hoc `db push`.

---

## 6. What Option B would mean concretely (future design)

This section is **not** an implementation ticket list. It is the shape of the work if the trigger fires.

### 6.1 Target data model (sketch)

```
Organization
  id, slug (unique), name, status, createdAt
  // branding, billingCustomerId, feature defaults — evolve from OrgSettings

OrganizationMember
  organizationId, clerkUserId, role (OWNER|ADMIN|STAFF|…)
  @@unique([organizationId, clerkUserId])

Event
  + organizationId  (required after backfill)
  slug unique **per organization** (change @@unique([organizationId, slug]))

// Nearly every install-global table either:
//   (a) gains organizationId, or
//   (b) is reachable only through Event.organizationId, or
//   (c) is explicitly platform-scoped (ConferenceOS operator only)
```

**Backfill for the existing install:** create Organization `"default"` (or the installer's display name, for example "Example Conf"), set `Event.organizationId` for all events, attach existing admins as OWNER/ADMIN members. Singleton `OrgSettings` becomes `Organization` settings (1:1 or merged).

### 6.2 Auth and request context

Every privileged request must resolve:

```
clerkUserId → activeOrganizationId → membership.role → authorize(action, resource)
```

Implications:

- Stop treating `publicMetadata.role === "admin"` as install-wide superuser for customer data (keep a **platform operator** escape hatch separate from tenant admin).
- Prefer **app-owned** membership tables for authorization of data; Clerk Organizations optional for UX (org switcher, invitations) but DB remains source of truth for isolation.
- Middleware / server helpers: `requireOrgAdmin(orgId)`, `requireEventAccess(eventId)` that join through `Event.organizationId`.
- API keys, MCP tokens, and webhooks must bind to an organization (and usually an event); never accept a bare secret that can list all tenants.

### 6.3 Query discipline (the real cost)

Tenancy is not a schema checkbox. Every path must enforce:

| Layer | Rule |
|---|---|
| Prisma queries | `where: { organizationId }` or `where: { event: { organizationId } }` — no naked `findMany` for admins |
| Server actions | Resolve org from session + resource; never trust client-supplied org id alone |
| Background jobs (Inngest) | Payload includes org+event; worker re-checks before send/charge |
| Stripe / Twilio / Resend | Per-tenant credentials **or** platform credentials with strict metadata + transfer logic (prefer per-tenant connected accounts / subaccounts when money moves) |
| Exports / GDPR | Erasure and export scoped to tenant; never cross-join PII |
| Search | Index and query filters include org |
| File storage | Path prefixes / bucket policies per org |
| Cache keys | Include org id |

Missing one list endpoint = cross-tenant data leak.

### 6.4 Routing and domains

Options (choose later with product):

1. **Path:** `org.example.com/o/[orgSlug]/events/[eventSlug]` — simple, ugly.
2. **Subdomain:** `[orgSlug].hosted.example.com` — clean SaaS feel; needs wildcard TLS and host routing.
3. **Custom domain per org or event** (related to custom-domain work) — already event-oriented; must not allow host → wrong org rewrite.

`Event.slug` uniqueness must become **(organizationId, slug)** or host-scoped resolution must disambiguate.

### 6.5 Secrets and billing

| Concern | Install-per-org | Multi-tenant hosted |
|---|---|---|
| Stripe | One account per install | Stripe Connect or per-org keys; never charge tenant A with tenant B’s webhook confusion |
| Email/SMS | One From / one A2P brand | Per-tenant sending identity or strict subaccount mapping |
| Clerk | One instance | One instance with org membership **or** per-tenant Clerk (defeats shared deploy) |
| AI keys | Shared platform cost | Meter per org; prompt context must not include other tenants’ data |

---

## 7. Migration path (single-tenant → multi-tenant)

Only if Option B is approved. **Order is deliberate; do not skip to “add organizationId everywhere” in one PR.**

### Phase 0 — Decision gate (this doc)

- [x] Design written
- [ ] Mark approves Option A hold **or** Option B program
- [ ] Named customer / trigger documented
- [ ] Explicit non-goals locked (no nested sub-accounts v1, no cross-tenant analytics, etc.)

### Phase 1 — Precursors (still single-tenant, low risk)

Ship without multi-tenant semantics:

1. **Stable org settings singleton** (#28 / OrgSettings) — still one org, but clear “org config” API surface.
2. **Event-scoped authorization matrix** (authorize spine / EventRole) — admins act in event context, not only global role.
3. **Service-layer inventory**: list every `prisma.*.findMany` under organizer/admin and every job that loads PII; tag “needs org scope later.”
4. **Integration boundary**: document which secrets are install-level vs event-level today.

No `Organization` table required yet.

### Phase 2 — Additive schema (still one tenant in production)

Behind feature flag / without enforcing multi-org UX:

1. Add `Organization` + `OrganizationMember`.
2. Add nullable `Event.organizationId`; backfill default org; then require NOT NULL in a follow-up migration after verify.
3. **Do not** change slug uniqueness or kill global admin until Phase 3.
4. Dual-write membership for existing admins.

Gate: drift check on nonprod; restore drill; security review checklist.

### Phase 3 — Enforcement (hard cutover program)

Multiple small PRs, each with isolation tests:

1. Session resolves `activeOrganizationId`.
2. Replace install-wide admin data access with org-scoped helpers.
3. Scope jobs, webhooks, API keys, search, exports.
4. Change `Event.slug` uniqueness; fix host routing.
5. Platform operator role (ConferenceOS staff) separate from tenant admin.
6. Turn on second org in **nonprod only**; red-team IDOR suite; then consider prod.

### Phase 4 — Product surface

Org switcher, invites, billing, per-org domains, onboarding — only after enforcement tests are green.

### Explicit non-goals for v1 of Option B

- Nested sub-accounts / regions hierarchy
- Cross-tenant attendee identity graph (one UserProfile spanning competitor orgs)
- Moving existing self-hosted customers onto a shared cloud without their consent
- Speculative `Organization` stub with no enforcement (Option C)

---

## 8. Biggest risks

### 8.1 Data isolation bugs (severity: critical)

| Failure mode | Example |
|---|---|
| IDOR by id | `getRegistration(id)` without org check → other tenant’s PII |
| List leakage | Organizer search / reports `findMany` without org filter |
| Job misfire | Broadcast/Inngest run uses wrong event → SMS to wrong list |
| Export / GDPR | “Erase me” deletes or exports wrong tenant’s rows |
| File URLs | Guessable UploadThing paths across orgs |
| Analytics | PageView / PostHog properties omit org → mixed funnels |

**Mitigation:** centralized data access helpers; integration tests that seed two orgs and assert zero cross-reads; forbid raw Prisma in route handlers over time (service layer).

### 8.2 Auth scope creep (severity: critical)

| Failure mode | Example |
|---|---|
| Global admin remains | `requireAdmin()` still means “see all tenants” after org launch |
| Client-supplied org id trusted | Attacker sets `organizationId` in form body |
| Metadata-only roles | Clerk publicMetadata forged or stale vs DB membership |
| Demo / setup paths | Fail-open if Clerk misconfigured (must stay fail-closed) |
| API keys / MCP | Token without org binding becomes master key |
| Webhook confusion | Stripe/Twilio signature valid but event maps to wrong tenant |

**Mitigation:** membership table as source of truth; org id from session membership, not body; separate platform operator; bind every automation credential to org (and event when possible).

### 8.3 Payments and messaging (severity: critical / legal)

Charging or messaging the wrong tenant is worse than a UI bug. Prefer **not** sharing a single Stripe account’s charge flow across tenants without Connect-style separation and webhook routing tests.

### 8.4 Migration and ops (severity: high)

- Shared prod schema: multi-tenant migrations are high-blast-radius; serialize schema deploys (Rule 5).
- Backfill mistakes leave null `organizationId` rows that bypass filters.
- Partial deploy: new code enforces org, old jobs do not (or reverse).
- Claim/hot-file contention on `prisma/schema.prisma` during concurrent agent work.

### 8.5 Product / positioning (severity: medium)

Shipping half multi-tenant invites sales and marketing to claim SaaS multi-tenancy before isolation is real — conflicts with [`PRODUCT-POSITIONING.md`](./PRODUCT-POSITIONING.md) and creates liability.

### 8.6 Confusion with existing “Organization” names (severity: low–medium)

`AffiliateOrganization`, employer free-text, and JSON-LD `Organization` are not tenants. Naming the tenant model `Organization` is fine if docs and UI say **tenant / account**; avoid renaming affiliate tables in the same program.

---

## 9. What may be shipped now (and what must not)

### Allowed now (this PR)

- This design document only.
- Issue #4 comment / PR linking here.
- Hardening that is valuable **without** multi-tenancy: event-scoped authz, fail-closed admin, service-layer discipline, audit logs — as their **own** issues.

### Explicitly out of scope for unsupervised / speculative work

- `Organization` / `organizationId` schema on the shared prod path
- Clerk Organizations enablement as a tenancy substitute without DB isolation
- Changing `Event.slug` uniqueness
- Row-level security experiments in Neon without a full access-layer plan
- Any PR that “adds the model stub so we can fill it in later” without Mark’s Phase 0 approval

### Small additive pieces considered and rejected for this issue

| Idea | Why not now |
|---|---|
| Empty `Organization` model | Option C; false security; burns schema claim; overlaps #28 OrgSettings |
| `organizationId` nullable columns | Encourages unfiltered writes; migration trap |
| Clerk org switcher UI only | Identity without data isolation |

---

## 10. Related work (coordinate; do not subsume)

| Work | Relation |
|---|---|
| #28 first-run setup / OrgSettings singleton | Install-per-org config surface; **not** multi-tenant |
| #3 custom domains | Event (or later org) host routing; careful with tenant resolution |
| Authz spine / EventRole | Prerequisite quality for Phase 1 |
| #107 EULA acceptance | Per-install legal gate; multi-tenant would need per-org acceptance |
| #95 field encryption, #140 GDPR | Harder under multi-tenant; isolation tests must include these |
| Install contract / bootstrap | **Current** multi-tenancy mechanism |
| Swoogo gap label | Competitive note only; not a build mandate |

---

## 11. Decision record

| Decision | Choice |
|---|---|
| Near-term architecture | **Install-per-org** (Option A) |
| True multi-tenant shared DB | **Deferred** until trigger criteria (§5) |
| Speculative schema | **Forbidden** without Mark review |
| This deliverable | Design doc only for issue #4 |
| Implementation | Future scoped plan + multi-PR program; not one unsupervised PR |

**Sign-off required before Phase 2+:** Mark (product + risk), plus security-minded review of the isolation test plan.

---

## 12. Appendix — recon snapshot (2026-07-23)

Grounding facts from the tree at design time (will drift; re-verify before implementation):

- Auth: `src/lib/auth.ts` — Clerk `publicMetadata.role`; `requireAdmin` is install-wide.
- No `Organization` / `OrgSettings` model in live `prisma/schema.prisma` yet; OrgSettings described in `docs/schema-delta.md` §O as singleton.
- `Event.slug` is `@unique` globally.
- `AffiliateOrganization` is event-scoped scholarship partner, not a tenant.
- `UserProfile.clerkUserId` is globally unique.
- Deployment model: Vercel + Neon; schema applies via guarded production build path; concurrent agents must not land large tenancy migrations unclaimed.

---

## 13. Suggested follow-up (only after Mark approves Option B)

1. Write `docs/multi-tenant-implementation-plan.md` with PR DAG (Phase 2–4), owners, and test matrix (two-org IDOR suite).
2. Claim schema in an open PR body with named models; one schema claimant at a time.
3. Nonprod-only second organization drill before any production backfill.
4. Update `PRODUCT-POSITIONING.md` **only when** isolation is proven — not when schema lands.

Until then: **close or park issue #4 as design-complete / deferred**, and treat install-per-customer, customer-owned as the supported answer to “multi-tenant.”
