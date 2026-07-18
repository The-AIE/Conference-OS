# Change Log: 2026-07-17/18 Multi-Agent Run — "Bigger Stuff"

Audience: a human operator or an AI agent that needs to know what shipped in this run, what was assumed along the way, and what's still open. Every claim below was checked against the real `git log`, the live prod DB (queried directly via `vercel env pull --environment production` + an explicit Prisma URL, not trusted from agent self-reports), and `curl` against `https://conference-os-vercel.vercel.app`.

## What shipped

### 1. Real All Things AI 2026 session import (multi-speaker groundwork)
- Commit `e5aaaff` — `feat: idempotent importer for the real All Things AI 2026 sessions`.
- Replaced an uncommitted, buggy prior importer with `scripts/ata-2026-mapping.mjs` (pure mapping helpers), `scripts/extract-ata-2026-source.mjs` (pulls session data straight out of the sibling `allthingsai-org` repo, or falls back to a cached `prisma/seed-data/sessions-2026.json`), and `scripts/import-ata-2026-sessions.mjs` (idempotent upsert by `Session.slug`, scoped only to the `all-things-ai-2026` event, dry-run supported).
- Fixed one real data bug in prod: the session `building-agents-with-granite` had landed on the wrong date (2026-03-18, a Wednesday) because the old importer trusted a free-text `date` string instead of anchoring off the structured `day` field.
- **Verified against prod (2026-07-18):** the `all-things-ai-2026` event now has **64 sessions**, matches the importer's idempotent re-run report (0 created / 0 updated / 64 unchanged on the second pass).

### 2. Schema: multi-speaker sessions, user profiles, Meetup events
- Migration `20260717215341_multi_speaker_user_profiles_meetup_events`, commit `d83efe1` — purely additive (no drops): `Session.slug`/`tags`/`slideCount`/`slidesBaseUrl`, a new `SessionSpeaker` model (cascade FK + `sessionId` index, groundwork for multiple speakers per session), a new `UserProfile` model, a new `MeetupEvent` model.
- **This was already applied to prod and merged before this run's mutation phase started.** The schema-migration agent in this run re-ran the full drift-safe protocol (`prisma validate`, `prisma migrate diff` against the real prod URL, `prisma migrate status`, `prisma generate`, `npm run build`) and confirmed a zero-diff, already-in-sync state — no new migration or commit was needed.

### 3. Profile page
- Commit `3d90386` — `feat(profile): add user profile page and API`.
- `GET`/`PUT /api/profile` (`src/app/api/profile/route.ts`), gated by a `requireProfileUser()` helper (same fail-closed shape as `requireAdminApi()`, but no role check — any signed-in user can read/write their own row). Clerk basics come from `getCurrentUser()`, never `sessionClaims.metadata`.
- Validation: `src/lib/profile-validation.ts` (zod) — empty string clears a field, an omitted field leaves it untouched (partial `PUT` doesn't clobber the rest of the row).
- Page: `src/app/(public)/profile/page.tsx` + `profile-form.tsx` — editable fields (city, state, workplace, job title, bio, X/LinkedIn/GitHub/website), plus a read-only "Past events" list sourced from the caller's own `Registration` rows.
- Nav: `UserButton` menu in `src/components/home-nav-auth.tsx` now has a "My Profile" link to `/profile`.
- Tests: `tests/unit/profile-validation.test.ts` — 8 Vitest cases (full/partial payloads, empty-string-clears-field, invalid URLs, over-length bio, non-string input, no-op on `{}`).
- **Verified against prod (2026-07-18):** `UserProfile` table exists and is queryable; row count is 0, which is expected — the feature is brand-new and no one has saved a profile yet.

### 4. Role-aware post-login landing (`/dashboard`)
- Commit `f78ecd6` — `feat: role-aware post-login landing at /dashboard with role portal stubs`.
- **Already implemented and merged before this run's mutation phase started**; this run verified rather than re-built it.
- `src/app/(public)/dashboard/page.tsx` reads `getCurrentUser().role` (which internally uses `currentUser().publicMetadata`, per the documented convention in `src/lib/auth.ts`) and redirects: `admin` → `/organizer`, `speaker`/`sponsor`/`reviewer`/`promoter` → their stub page, `attendee`/no role → `/profile`, unauthenticated → `/sign-in`.
- Stub pages at `/speaker`, `/sponsor`, `/reviewer`, `/promoter` share `src/components/role-stub.tsx` — placeholder banner + "coming soon" list + links back to profile/events. **These are stubs only — no real dashboards.** See "Known gaps" below.
- Post-sign-in redirect wired via the `fallbackRedirectUrl="/dashboard"` prop on Clerk's `<SignIn>`/`<SignUp>` components (a deliberate code-level choice over the `NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL` env var, so no Vercel env change was needed).
- `src/middleware.ts` does not list `/dashboard` or the four portal routes as public, so Clerk's `auth.protect()` enforces sign-in before any role check runs.

### 5. Meetup integration (community meetups on the events page)
- Commit `bb077ec` — `feat(meetup): sync all-things-ai-live events via iCal feed`.
- **Recon spike finding that drove the approach:** Meetup's GraphQL API is gated behind a Meetup Pro subscription Mark doesn't have (organizer status alone isn't enough — Meetup's own docs say Pro is what "gives you API access"), so the API route was ruled out. The public iCal feed at `https://www.meetup.com/all-things-ai-live/events/ical/` needs no auth and was verified live (HTTP 200) during recon.
- Built `src/lib/meetup.ts` — a dependency-free ICS parser (no new npm package) plus `fetchMeetupIcs`/`fetchUpcomingMeetupEvents`/`syncMeetupEvents` (upserts `MeetupEvent` keyed on the iCal `UID`) and `fetchDisplayMeetupEvents` (never throws — used by the public page so a feed outage never breaks `/events`).
- `POST/GET /api/meetup/sync` (`src/app/api/meetup/sync/route.ts`), gated by `requireAdminApi()` **or** a `CRON_SECRET` bearer token.
- `meetupDailySync` in `src/inngest/functions.ts`, cron `0 13 * * *` (13:00 UTC daily).
- `/events` now has a "Community Meetups" section rendering upcoming `MeetupEvent` rows with a badge, linking out to the Meetup event/group URL.
- Tests: `tests/unit/meetup.test.ts` — 6 Vitest cases, including the exact worked example from the recon spike (Build an Agent Day - Atlanta, 08:00 ET → 12:00 UTC).
- **Verified against prod (2026-07-18):** `MeetupEvent` table has 2 real rows — "Build an Agent Day - Atlanta" (2026-07-22) and "Build an Agent Day - Charlotte" (2026-07-28) — synced from the live feed.

### 6. Authorization fixes (found by this run's security verification lens)
Not called out by name in the top-line feature list, but real, committed, and part of this run — three commits closing missing-auth-check gaps discovered by an authorization sweep across `/organizer` routes:
- `241632f` — `updateCfpSubmissionStatus`/`withdrawCfpSubmission` had **no auth check at all** (anyone could accept/decline/withdraw talk submissions); gated with `requireAdmin()`. `scoreCfpSubmission` only required *any* logged-in user; changed to `requireRole('reviewer')`. The CFP review queue page (exposing confidential submissions + reviewer notes) had no auth check; gated with `requireRole('reviewer')`.
- `3115307` — ESP config page/actions and promoter-reports page/actions had **no auth import or check at all**; the reports page in particular rendered attendee PII and share tokens to any unauthenticated visitor. Gated all four with `requireAdmin()`.
- `8ed2401` — session-review and traffic-analytics pages had no `requireAdmin()`; scholarship-status actions (`updateScholarshipStatus`, `bulkUpdateStatus`) only checked "any logged-in user," letting a signed-in attendee approve their own scholarship application and self-mint a 100%-off discount code. All changed to `requireAdmin()`.

### 7. Event restructure — the 2027 event import
- Commit `50bca74` — `fix: import staged all-things-ai-2027 event into prod DB`.
- A "All Things AI 2027" event existed only on the dev/staging DB (seeded via `prisma/seed.ts`) and had never been imported to prod, so `/events/all-things-ai-2027` 404'd and the event was invisible on `/events`. `prisma/seed.ts` refuses to run against prod (it's destructive), so a small, idempotent, non-destructive script (`scripts/import-all-things-ai-2027-event.mjs`) copies just that event's `Event`/`Venue`/`Track`/`Session` rows from source to target, upserting by unique keys. Sessions were included (not just the bare `Event` row) because `/events` routes any event with zero sessions/registrations + a `websiteUrl` out to that external site instead of an in-app page — importing sessions avoids that misclassification.
- **Verified against prod (2026-07-18):** both `https://conference-os-vercel.vercel.app/events/all-things-ai-2026` and `.../events/all-things-ai-2027` return HTTP 200, and `/events` returns 200.

## Assumptions made (read this section before trusting any date in this repo)

**The event restructure, verified against live prod data — corrects an inaccurate assumption in this run's own task brief:**

Before this run (per recon), prod had a single `Event` row (`id cmnkb1jzt000ccbq9qygzsla8`) with slug `all-things-ai-2026`, dated **Sept 15-16, 2026**, status `PUBLISHED`, with 12 sessions/3 tracks. By the time this run's mutation phase started, that *same row* had already been changed (in an earlier, unlogged pass — not a commit in this run) to dates **March 23-24, 2026**, status `COMPLETED`, and 64 real archived sessions — i.e. it became the historical-archive event, keeping its original slug/id throughout. Separately, a **new** `Event` row (`id cmrppagz20002cb5rnutfv33l`) was created for the upcoming conference, slug `all-things-ai-2027`, status `PUBLISHED`, 12 staged sessions/12 tracks — this run's commit `50bca74` is what copied that row from dev/staging into prod.

- **This run's task brief assumed the 2027 event's dates were April 16-18, 2027. That is wrong.** The actual dates, verified directly against the live prod DB on 2026-07-18, are **March 22-23, 2027** (`startDate: 2027-03-22T12:00:00.000Z`, `endDate: 2027-03-23T22:00:00.000Z`) — matching `prisma/seed.ts`'s staged values. Anyone communicating "April 16-18" for All Things AI 2027 is repeating a bad assumption; use March 22-23, 2027.
- **Practical consequence for anyone with an old link:** any previously shared `/events/all-things-ai-2026` link now shows the **past** (March 2026, completed) conference, not a future one — because the slug `all-things-ai-2026` was reused for the archive rather than retired. The upcoming conference lives at `/events/all-things-ai-2027`.
- **SessionType mapping judgment calls** (in `scripts/ata-2026-mapping.mjs`, per its own inline comments): the source data's free-text session types were normalized into the schema's `SessionType` enum using documented heuristics (e.g. workshop/hands-on language → `WORKSHOP`, keynote language → `KEYNOTE`, otherwise `TALK`) — read the file's comments before assuming a given session's type is authoritative; a few are best-effort classifications, not sourced directly from a structured field.
- **The color-contrast a11y finding needs a correction, too.** This run's verification-lens output reports a WCAG color-contrast finding (axe-core "serious" violations, e.g. `#0000ee` link text at 1.95:1 contrast) as `fixed: true`. Checking `git log` for this run's mutation window (`d83efe1`..`50bca74`, 17:55-21:47 on 2026-07-17) shows **no commit touched `page.tsx` or any related CSS/component file** — the actual fix (darkening the sessions-ribbon background, standardizing label opacity to `text-white/55`, marking the footer divider `aria-hidden`) shipped earlier the same day in `a626e68` (`fix: WCAG AA color-contrast failures across homepage/footer/nav`, 08:47), well before this run's mutation phase began. Most likely the verification lens re-ran the axe/Playwright check against a build that already had that earlier fix and correctly reported the test now passing — but "fixed: true" should not be read as "this run shipped a contrast fix." It didn't; it confirmed one that already existed.

## Test coverage added, and how to run it

| What | File | Runner | Count |
|---|---|---|---|
| Profile validation (zod schema, partial-update semantics) | `tests/unit/profile-validation.test.ts` | Vitest | 8 tests |
| Meetup ICS parsing/mapping | `tests/unit/meetup.test.ts` | Vitest | 6 tests |
| ATA-2026 session-import mapping helpers | `scripts/import-ata-2026-sessions.test.mjs` | `node:test` | 15 tests |
| E2E smoke — fixed stale event-slug reference (`/events/2026` → `/events/all-things-ai-2026`) | `tests/e2e/smoke.spec.ts` | Playwright | (existing suite) |

Run them:
```
cd /Users/mrhinkle/conference-os
npm test                                   # Vitest unit suite (profile-validation, meetup, + existing)
node --test scripts/import-ata-2026-sessions.test.mjs   # import-mapping unit tests
npm run test:e2e                           # Playwright, incl. a11y (axe-core) checks
npm run lint && npm run build              # required green before any commit in this repo
```

## Known gaps / deferred items

- **Full reviewer and promoter dashboards are deferred.** `/reviewer` and `/promoter` are stubs (`src/components/role-stub.tsx`) showing a single trivial count query (`cfpScore.count()` / `promoterReport.count()`) wrapped in try/catch, not real dashboards. Same for `/speaker` and `/sponsor`. This was explicit scope for this run ("stub only") — building them out is future work.
- **Shadow mode / account impersonation is out of scope by explicit prior decision** (Mark cancelled it) and was correctly not touched by any workstream in this run.
- **Local dev DB is missing the `all-things-ai-2026` event**, so two things fail *locally only* (both confirmed unrelated to this run's code changes — prod is fine, see verification above):
  - `tests/e2e/smoke.spec.ts` — `2026 archive renders sessions` — `GET /events/all-things-ai-2026` 404s against `localhost:3000` because Mark's local `DATABASE_URL` points at the `dev` Neon branch, which doesn't have that event seeded.
  - `npm run test:lh` (Lighthouse CI) — fatally errors on its second configured URL (`/events/all-things-ai-2026`) for the same reason (`ERRORED_DOCUMENT_REQUEST`, status 404), so the LHCI assert/upload stages never complete locally.
  - Fix (not done in this run): seed or import the `all-things-ai-2026` event onto the local `dev` Neon branch, or point `lighthouserc.json`/the e2e config at an event slug that actually exists in dev.
- **The audit-brief premise about the 2027 event was wrong at the time it was written** — a verification-lens finding noted the brief assumed the staged `all-things-ai-2027` event (with its 12 sessions) should already exist untouched in prod; it didn't exist in prod at all until this run's `50bca74` import. That's now resolved (see "What shipped" #7), but the underlying lesson — audit briefs describing a "current state" should be re-verified against the live DB, not assumed — applies broadly, per the two corrections in the "Assumptions" section above.
