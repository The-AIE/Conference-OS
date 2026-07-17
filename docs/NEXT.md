# NEXT — Ordered Task Queue for Executing Agents

Written by the architect session 2026-07-17. This is the handoff: any competent mid-tier agent can execute these top-to-bottom. Rules of engagement: `docs/runbooks/agent-qa-playbook.md`. Definitions of done are exact — do not merge with a partially met DoD. Anything marked **[C-review]** requires a top-tier model review before merge.

## Queue 1 — Stabilize (do in order; nothing else starts first)

### 1.1 Fail-closed auth (S-1/B-1) **[C-review]**
Files: `src/lib/auth.ts`, `src/middleware.ts`.
Replace every demo-mode fallback: when Clerk env is missing/placeholder, `requireAuth`/`requireRole`/`requireAdmin` must throw/redirect to a static `/setup-required` page (create it: no data, no nav), and middleware must block all non-public routes. Delete `getCurrentUser`'s demo object — return null.
DoD: `tests/spec/auth-matrix.spec.ts` "fail-closed" todos converted to real integration tests and green; manual check: unset Clerk env, `/admin` unreachable.

### 1.2 Build green (S-2)
a. `npx shadcn@latest init` + add: card button badge input label select table (imports in untracked pages expect them).
b. Add Prisma models `SessionReview`, `AuditLog` exactly per `docs/schema-delta.md` §A (fields as written).
c. Delete (git rm the untracked files) these parked features: `admin/backups`, `admin/auth-settings`, `admin/events/[slug]/theme` pages + `api/admin/backup`. Log the deletion in BACKLOG decisions.
d. Rewrite `api/comms/ticklers` against `AssetDeadline` (§L) — or stub it returning 501 with a TODO if §L models aren't in this PR; either way it must compile.
e. Fix remaining small errors (`sitemap.ts`, `not-found.tsx`, `setup/page.tsx`, `SpeakerCard.tsx`, `AuthProviders.tsx`, `mcp-server.ts`, `api/mcp`, `notify`, v1 reviews routes → point at `sessionReview`).
DoD: `npx tsc --noEmit` = 0 errors; `npm run lint` clean; `npm run build` succeeds.

### 1.3 Database split + baseline (S-3) **[C-review]**
Create Neon branch `dev`; point local `.env` at it; `npx prisma migrate dev --name baseline`; commit `prisma/migrations/`; document both URLs in runbook. Add seed guard per BACKLOG B-5: `prisma/seed.ts` refuses to run if `DATABASE_URL` host matches the production host unless `SEED_FORCE=1`.
DoD: migrations dir committed; seed runs on dev branch; seed against prod URL refuses.

### 1.4 Run the seeder + verify archive
`npm run seed` on dev DB. DoD: console reports 83 speakers / 64 sessions / 8 DCC rooms; spot-check 3 sessions have correct room + times.

### 1.5 CI live (S-6)
Move `docs/templates/ci.yml` to `.github/workflows/ci.yml` (remote tools cannot write workflow files — do this with local shell/git), commit, push. Fix anything red. DoD: green run on GitHub for a no-op PR.

### 1.6 Inngest hello world (S-5)
`npm i inngest`; `src/inngest/client.ts` + `src/app/api/inngest/route.ts`; one function `app/health.heartbeat` on cron `0 * * * *` writing a `DomainEvent` row (add model §G in this PR). Register URL in Inngest dashboard (env vars per runbook §5).
DoD: heartbeat visible in Inngest dashboard + DomainEvent rows accumulating on dev.

### 1.7 Staging environment (F-44)
Neon branch `staging` (from production schema, seeded); second Vercel project or a `staging` git branch with its own env scope: `NEXT_PUBLIC_APP_ENV=staging`, staging DATABASE_URL, `sk_test_` Stripe, Twilio TEST credentials + magic numbers, staging Clerk instance. App behavior on staging: `<meta name="robots" content="noindex">` + X-Robots-Tag, visible "STAGING" banner, seed allowed. Promotion = deploy the same commit to production — never copy data upward.
DoD: staging URL live with banner + noindex; `npm run bootstrap -- --staging` passes; test SMS on staging hits Twilio test creds only.

## Queue 2 — Phase 1 SMS plumbing (after Queue 1; spec: handoff doc + §B)
Order: sms_messages log migration (Tier A) → outbound send service **[C-review]** → Twilio webhook + signature validation **[C-review]** → router state machine **[C: implement AND review — convert all 26 `tests/spec/sms-router.spec.ts` todos first]** → status callbacks (Tier B) → admin log viewer (Tier A/B).

## Queue 3 — Phase 2 (marketing site + profiles; spec §J/K/O)
OrgSettings + org home at `/` (Tier B, Launchpad theme tokens) → `/organizer` rename w/ redirects (Tier A) → SpeakerProfile migration + speaker pages (Tier B) → sponsor pages (Tier B) → archive showcase mode for `/2026` (Tier B) → About page (Tier A draft + SEO checklist from `docs/research/best-practices.md` §1; add to lighthouserc URLs) → ui-ux-pro-max skill review before merge (gate).

## Standing orders for every queue item

1. Generate/extend the spec suite BEFORE coding (see testing-strategy "tests-from-spec").
2. Feature flags: new user-facing features land behind §Y flags, default OFF except core pages.
3. Every mutation goes through a service function that writes AuditLog.
4. Update `.env.example` + `scripts/bootstrap.ts` + runbook when adding configuration (the install contract).
5. Update BACKLOG.md status as you go; append decisions with dates.
6. In-app help: every new settings field ships with a help entry (docs-as-data, F-24).

## Architect-reserved (bring back a top-tier model; do NOT delegate)

Router + scheduler design reviews, Phase 9 security (threat model exists in handoff; execution is Tier C), contract e-sign integrity (F-35), lead token crypto (F-39), Stripe money paths (F-31), and any decision that contradicts `docs/schema-delta.md` — if the schema fights reality, stop and escalate rather than improvise.
