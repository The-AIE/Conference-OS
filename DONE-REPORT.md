# DONE-REPORT — #791 Media registration application form + organizer approval queue

Branch: `fleet/791-media-registration`
Lane worktree: `~/workspace/cos-lanes/lane-791`
Date: 2026-08-03

## Summary

Shipped the useful slice of Workstream G / #771 (full Media Room stays open as
enhancement). Media get a **registration application + organizer approval
queue**, not a role. Explicitly no MEDIA role, no ACL change, no Announcement
model, no tokenized resources page (#793), no approval→comped Registration
conversion (#792).

### What was built

1. **Schema (additive only)**
   - `MediaRegistration` model + `MediaRegistrationStatus` enum
     (`SUBMITTED` → `APPROVED` | `DENIED`)
   - `Event.mediaRegistrations` back-relation
   - Migration `prisma/migrations/20260803120000_media_registration/`
   - `SCHEMA-NOTES.md` documents every new line

2. **Public form**
   - `/events/[eventSlug]/media/apply` — name, email, outlet, role/title,
     portfolio/masthead URL, coverage intent, dates attending
   - Confirm page at `/events/[eventSlug]/media/confirm` (no PII exposed)
   - `FieldHelp` on every field
   - Honeypot + `assertNotBot` + `assertPublicActionRateLimit('public:media-registration-submit', 'publicForm')`

3. **Organizer queue**
   - `/organizer/events/[slug]/media` — stats, status filter, text search
     (name/email/outlet/role), sort, expand detail, approve/deny + bulk
   - Nav tab `Media` (`media.nav.ts`, order 61, audience group) via `gen:nav`

4. **Activity**
   - Reused `media.application.submitted` / `media.application.approved`
   - Added `media.application.denied`
   - Payload omits email (PII #95); email used only for delivery

5. **Tests**
   - Lifecycle transitions
   - Form validation
   - Rate-limit + honeypot + bot gate
   - Approve/deny authorization (requireAdmin)
   - Nav registry updated for Media tab

### Patterns copied from

| Area | Source |
| --- | --- |
| Schema shape / review fields | `ScholarshipApplication` |
| Public form + honeypot | `scholarships/apply/scholarship-apply-form.tsx` |
| Rate limit + bot gate | `scholarships/actions.ts` (`assertPublicActionRateLimit`, `assertNotBot`) |
| Organizer queue UI | `scholarships/scholarships-client.tsx` (simplified) |
| Nav registration | `scholarships.nav.ts` + `npm run gen:nav` |
| Activity write | CFP `recordActivity` + existing `ACTIVITY_EVENT_NAMES.mediaApplication*` |
| Field help | `FieldHelp` + `FIELD_HELP` registry |
| Auth on decide | `requireAdmin` catch → `{ error: 'Unauthorized' }` (CFP guard pattern) |

### Judgment calls

- Status default is **`SUBMITTED`** (issue AC language) rather than scholarship’s
  `PENDING`.
- **No `mediaOpen` Event flag** — AC did not require a close toggle; form is
  available whenever the event exists.
- **No registration conversion** on approve — #792.
- **Free-text `datesAttending`** rather than date pickers (coverage windows vary).
- Activity fields intentionally **exclude email**; confirmation/decision emails
  still send to the applicant.
- Error logs do not include request bodies or email addresses.
- Nav order **61** sits between Scholarships (60) and CE readiness (62).

## Gate output (real)

### `npx prisma generate`

```
Loaded Prisma config from prisma.config.ts.

Prisma schema loaded from prisma/schema.prisma.

✔ Generated Prisma Client (v7.9.1) to ./node_modules/@prisma/client in 578ms

Start by importing your Prisma Client (See: https://pris.ly/d/importing-client)
```

### `npx tsc --noEmit`

```
tsc exit: 0
```

(Zero diagnostics; zero new errors vs branch point.)

### `npm run build`

```
▲ Next.js 16.2.12 (Turbopack)
✓ Compiled successfully in 13.2s
  Running TypeScript ...
  Finished TypeScript in 16.1s ...
```

Routes registered include:

```
├ ƒ /events/[eventSlug]/media/apply
├ ƒ /events/[eventSlug]/media/confirm
├ ƒ /organizer/events/[slug]/media
```

Note: during static page generation the log shows many
`prisma:error Invalid prisma.event.findMany()` lines when no local DB is
configured. The build still completed successfully and exited 0 (pre-existing
behavior for SSG without DATABASE_URL, not introduced by this change).

### `npx vitest run`

```
 Test Files  389 passed | 1 skipped (390)
      Tests  4089 passed | 49 todo (4138)
   Start at  05:27:47
   Duration  11.20s (transform 14.73s, setup 0ms, import 40.29s, tests 15.33s, environment 5.86s)
```

Zero failures. New media tests: lifecycle, validation, rate-limit, approve-auth
all green.

## Round 2 — cross-vendor (Codex) fix pass, 2026-08-03

Worktree: `lane-791-round1`, branch `fleet/791-round1`, PR head `79594807`.
Codex found 2 BLOCKER + 3 HIGH + 5 MEDIUM + 1 NIT. Per-finding account below,
with real grep/file output as proof.

### BLOCKER 1 — PII queue reachable via demo-mode auth bypass

`src/app/(admin)/organizer/events/[slug]/media/page.tsx` called
`requireAdminOrDemoEvent(slug)`, which admits a non-admin visitor carrying a
client-writable demo-mode session cookie whenever `Event.demoMode` is true.
Replaced with `requireAdmin()` — no demo-mode carve-out, matching the gate
`actions.ts`'s approve/deny functions already use.

```
$ grep -n "requireAdmin\b\|requireAdminOrDemoEvent" "src/app/(admin)/organizer/events/[slug]/media/page.tsx"
8:import { requireAdmin } from '@/lib/auth';
33: * `requireAdmin` (see actions.ts) — this page now matches that gate exactly.
40:  await requireAdmin();
```

`requireAdminOrDemoEvent` no longer appears anywhere in the file (the one
match above is a doc-comment describing the *old* behavior, not a call).

Regression test added: `tests/unit/media-page-admin-only.test.ts` —
`readDemoSessionCookies` mocked to return `{active: true}` and the event
mocked with `demoMode: true` (the exact bypass shape), `requireAdmin` mocked
to reject; asserts the page still throws unauthorized and never reaches
`mediaRegistration.count` / `findMany` / `groupBy`. A second test asserts
`requireAdminOrDemoEvent` is never called at all.

```
$ npx vitest run tests/unit/media-page-admin-only.test.ts
 Test Files  1 passed (1)
      Tests  2 passed (2)
```

### BLOCKER 2 — approve/deny stale-read-then-write race

`decideMediaRegistration()` in `actions.ts` read the row, checked
`status === 'SUBMITTED'`, then wrote via a separate `.update()` — two
near-simultaneous decisions could both pass the read-check before either
wrote. Replaced with an atomic `updateMany` whose `where` re-asserts
`status: 'SUBMITTED'` at write time; only `count === 1` counts as a win, and
only the winner sends the email/records activity. `count === 0` returns
`"This application has already been decided."` instead of a silent no-op.
Pattern matched to `src/inngest/project-task-reminders.ts`'s claim-and-check
(#972 round 10):

```
$ grep -n "status: 'SUBMITTED'" "src/app/(public)/events/[eventSlug]/media/actions.ts"
94:        status: 'SUBMITTED',
212:  // `status: 'SUBMITTED'` in the `where` — not just the `id` — makes the
218:    where: { id: applicationId, status: 'SUBMITTED' },
```

Concurrency test added in `tests/unit/media-registration-approve-auth.test.ts`
("two near-simultaneous decisions..."): both calls read the same SUBMITTED
snapshot, `updateMany` mocked to return `{count:1}` then `{count:0}` (the
DB-level serialization), fired via `Promise.all`. Asserts exactly one
success, one failure matching `/already been decided/i`, `sendEmail` called
exactly once, `recordActivity` called exactly once.

```
$ npx vitest run tests/unit/media-registration-approve-auth.test.ts
 Test Files  1 passed (1)
      Tests  8 passed (8)
```

### HIGH 1 — applicant email in the URL query string

Search moved from a `?q=` URL param to a POST-based Server Action
(`searchMediaRegistrations` in `actions.ts`, admin-gated). `page.tsx` no
longer reads or builds a search filter from `searchParams` at all — the
server-rendered view is always the unfiltered-by-search status/sort/page
combination; `media-client.tsx` fetches and displays search results in local
component state only. An applicant email searched by an organizer never
touches the URL, browser history, or request telemetry.

```
$ grep -n "searchMediaRegistrations\|'q'" "src/app/(admin)/organizer/events/[slug]/media/page.tsx"
(no matches — page.tsx has no `q` handling left)
```

### HIGH 2 — silently swallowed email failures

`sendEmail()` results are now captured at every call site (submit, approve,
deny) and logged via `createLogger('media-registration')` on failure — with
the application id and error code only, never the email address (PII #95).
`submitMediaRegistration` and `updateMediaRegistrationStatus` /
`bulkUpdateMediaRegistrationStatus` now return `emailSent: boolean`. The
public confirmation page (`media/confirm/page.tsx`) reads a non-PII
`?emailSent=0` flag and swaps its copy so it never claims delivery succeeded
when it didn't; the organizer queue's success toast does the same
("...the notification email failed to send...").

**Judgment call:** no durable retry queue was added — this codebase has no
existing retry infrastructure for transactional email (scholarships/CFP/etc.
have the same fire-and-forget shape), so building one here would be a much
larger, higher-risk change than this round's scope. Logging + honest
UI signaling is the fix; a durable retry queue is a separate, cross-cutting
follow-up if Mark wants it.

### HIGH 3 — no confirmation before a terminal decision

Both single-row and bulk approve/deny now route through the existing
`ConfirmDialog` (`schedule/components/confirm-dialog.tsx`, already used for
attachment deletion and attendee-org removal) instead of firing immediately.

```
$ grep -n "ConfirmDialog\|pendingDecision" "src/app/(admin)/organizer/events/[slug]/media/media-client.tsx" | head -8
9:import ConfirmDialog from '@/app/(admin)/organizer/events/[slug]/schedule/components/confirm-dialog';
...
```

### MEDIUM 1 — media/apply not in the BotID protected-path list

Added both the canonical and custom-domain short-path entries:

```
$ grep -n "media/apply" src/lib/bot-protection-paths.ts
163:  { path: "/events/*/media/apply", method: "POST" },
164:  { path: "/media/apply", method: "POST" }, // custom-domain short path
```

Updated the route-contract test's hardcoded inventory
(`tests/unit/bot-protection-paths.test.ts`, now 38 entries / 16 flows); all 6
assertions in that file still pass, including the
canonical↔short-path-pairing and `mapCustomDomainPath` round-trip checks.

### MEDIUM 2 — bulk decisions only refreshed the UI on full-batch success

`bulkUpdateMediaRegistrationStatus` now also returns `succeededIds: string[]`.
The client refreshes whenever `updatedCount > 0` (not only on
`errors.length === 0`), and reconciles `selectedIds` against `succeededIds`
instead of clearing the whole selection or leaving it untouched.

### MEDIUM 3 — unvalidated `?status=` / unclamped `?page=`

`page.tsx` validates `status` against `isMediaRegistrationStatus()` before
using it in the Prisma `where` (falls back to `ALL` instead of casting a
bogus value straight into the enum), and clamps `pageNum` to
`Math.min(requestedPage, totalPages)` instead of returning a silent empty
page. The same validation/clamping is mirrored in the new
`searchMediaRegistrations` action.

### MEDIUM 4 — demo event: full form renders, then submission is rejected

`media/apply/page.tsx` now selects `demoMode` on the event query and renders
an explicit read-only notice instead of `MediaApplyForm` when
`event.demoMode` is true, instead of letting an applicant fill out the whole
form only to hit `actions.ts`'s generic demo-mode rejection.

### MEDIUM 5 — accessibility gaps in media-client.tsx / media-apply-form.tsx

- Sort `<select>` now has a proper `<label htmlFor="media-sort">` /
  `id="media-sort"` pair (was a label with no `htmlFor`).
- The per-row review-notes `FieldHelp` instance (which rendered the SAME
  `fieldHelpDescribedById('media.reviewNotes')` id once per row — duplicate
  ids — inside a `sr-only` wrapper that still left the button focusable) was
  replaced with ONE shared instance in the "Actions" column header; every
  row's input still points its `aria-describedby` at that single id.
- `media-apply-form.tsx`: every field (firstName, lastName, email, outlet,
  roleTitle, portfolioUrl, coverageIntent, datesAttending) now sets
  `aria-invalid` and includes a per-field error id
  (`role="alert"` on the error `<p>`) in `aria-describedby` alongside the
  existing `FieldHelp` id. The top-level submit-error banner also gained
  `role="alert" aria-live="assertive"`.

### MEDIUM 6 — search query pattern / redundant status-count queries

Took the low-risk part: `page.tsx`'s 4 separate per-status `count()` calls
plus the unfiltered total were consolidated into one `groupBy` (matching the
existing pattern in `analytics/actions.ts` / `reports/definitions/*.runner.ts`),
cutting the page's query count from 6 to 3 (1 filtered `count`, 1 `groupBy`,
1 `findMany`).

**Deferred:** the underlying `%term%` leading-wildcard `ILIKE` scan (can't
use a B-tree index) is unchanged — a `pg_trgm`/GIN index rework is a real
schema change under Neon's serialize-and-drift-check rules
(`docs/agent-harness.md`) and was judged out of scope for a fix round under
time pressure. Noting it here as the deferred remainder of this finding.

### NIT — DONE-REPORT.md trailing whitespace

Stripped every trailing-space hard-break in this file
(`sed -E 's/[ \t]+$//'`); `git diff --check` no longer flags it.

## Round 2 gate output (real)

```
$ npx prisma generate
Loaded Prisma config from prisma.config.ts.
Prisma schema loaded from prisma/schema.prisma.
✔ Generated Prisma Client (v7.9.1) to ./node_modules/@prisma/client in 970ms

$ npm run typecheck:ci
> NODE_OPTIONS=--max-old-space-size=6144 tsc --noEmit
EXIT: 0

$ npm run build
▲ Next.js ...
✓ Compiled successfully
(routes include /organizer/events/[slug]/media, /events/[eventSlug]/media/apply,
/events/[eventSlug]/media/confirm — build exits 0)

$ npx vitest run
 Test Files  390 passed | 1 skipped (391)
      Tests  4093 passed | 49 todo (4142)
```

(The `Missing runner for report "lonely"` trace after the vitest summary is
the documented harmless pre-existing artifact from concurrent worktree runs
on this machine — not a test failure, zero new failures vs branch point.)

## Commits

Local commits on `fleet/791-media-registration` (coordinator re-authors on push).
No GitHub / `gh` steps performed.

Round 2 fix-pass commits are local on `fleet/791-round1` (this worktree),
also `git commit -s`; no push, no `gh` performed, per this round's instructions.
