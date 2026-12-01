# Issue #529 verification

## Fix round 3 — 2026-12-01

The round started at `f568c551`. Fetched `origin/main`; it was already an
ancestor, so no merge was needed. All seven unresolved mrhinkle review
threads were read in full. The independent Grok re-review completed on the starting head. Its two new
Medium findings and two Low wording findings are addressed below.

| Thread | Change | Evidence |
|---|---|---|
| Undecided deletes attribution | Only explicit `denied` expires cookies; undecided neither collects nor deletes. | Middleware and tracking-route regression tests |
| Duplicate-cookie deadlock | Any exact decline wins; grants require all values to be exact grants. Choices clear duplicate visible ancestor domain/path copies before retaining a host-only root cookie. | Parser and banner collision tests |
| Repeated choice does not notify tabs | BroadcastChannel plus a changing choice/timestamp storage signal; receivers reread the cookie. | Repeated-choice and cross-tab tests |
| Guard covers unrelated attribution | Dedicated `marketing-consent-contract.ts`; only that exact path is classified, with negative neighbors. | Declaration and sensor tests |
| Duplicated cookie deletion | `expireTrackingCookies` beside `TRACKING_COOKIE_NAMES`, called by both paths. | Withdrawal checks for all three cookies |
| Pass-through banner | Public layout renders `MarketingConsentBanner` directly. | Public/event layout rendering tests |
| Duplicated policy date | One `PRIVACY_POLICY_LAST_UPDATED` constant, dated on the policy-text commit day; both pages and their tests read it. | Full policy snapshots and nonfuture-date assertion |

The cookie policy explains dormant attribution after consent expiry. The
organizer guide describes renewed consent, duplicate-cookie precedence,
blocked writes, and loss of landing parameters after navigation before acceptance.
The banner text and complete built-in policy text are pinned in tests.
Published operator overrides still need operator review.

## Red-first evidence

- Consent/browser/route/middleware regressions: **26 failed, 70 passed** before
  changes; the subsequent five-suite run passed all **108** tests.
- Exact declaration and sensor-path tests: **3 failed, 9 passed** before updating
  the exact hash/path entries.
- Complete cookie-policy snapshot: **1 failed, 1 passed** before the reviewed update.
- The expanded focused run passed **148 tests across seven files**. A later
  red-first regression covers a scoped grant surviving Decline; duplicate copies
  are now removed even when decline already wins.
- Removing the banner wrapper exposed an obsolete test import and a test helper
  invoking client hooks outside React. Both test harnesses now render the real
  banner through React; no production wrapper was restored.

## Independent re-review

- Medium: silent expiry did not automatically reopen the prompt. Policy and
  guide now distinguish server rejection from checking consent on page load
  or through Cookie preferences. Already-loaded third-party scripts may run
  until reload. Dormant-cookie reuse replaces the previous fresh-window claim.
- Medium: custom-head Vercel instrumentation ran before choice. Added its exact
  host to the consent-gated host set. Both event-layout cases failed before
  the change, then passed; the complete policy snapshot also failed before update.
- Low: embed/some redirect requests bypass cleanup. Policy now qualifies this.
- Low: browser/server cookie-input wording. Guide names `document.cookie`
  and the raw HTTP Cookie header explicitly.
- The first full suite had one failure: the edge import guard rejected the new
  pure module. An exact importer/module entry and negative neighbors fix it.
  All 195 focused import/browser tests then passed, including stale-grant loss.
- Manual mutations widening declaration-name, sensor-path, and edge-import
  exceptions were killed; every mutated file was restored byte-for-byte.

## Required verification

Final gate results and the exact head are recorded in the PR body and the
coordinator's `result-529.md`. This report does not substitute compilation or
mocked writes for browser/server checks. No integration test file was changed.
The mutation executor runs on the committed head before pushing; its result is in the PR body.
All new commits use the configured identity, DCO sign-off, and final
`Agent-Vendor: codex` trailer. No pushed history is rewritten.

- Prisma generation and final typecheck passed.
- Full lint exhausted 6144 MiB; the permitted 8192 MiB retry passed with zero
  errors and 133 warnings. Later changed files passed a 6144 MiB lint check.
- Full Vitest: 984 files, 16,542 passed tests, 15 TODOs.
- All script tests: 1,864 passed, one skipped, zero failures.
- Production build passed with PostgreSQL stopped; database-unavailable fallbacks
  logged expected connection errors. No fresh paid-registration E2E is claimed.
- Built-app API checks proved dormant-cookie preservation and three-cookie
  deletion only on explicit decline, including mixed duplicate choices.
- Real Chromium checks proved parent-domain/path collision recovery and repeated
  same-choice notification with either BroadcastChannel or storage disabled.
- Desktop/mobile browser checks proved blocked Decline dismissal, blocked Accept
  staying open, and no persisted preference when writes are blocked.
- Cross-model review (GPT-5) found no remaining source or decision-trail flags.

## Earlier rounds

Prior evidence remains in this file's history at `f568c551`. Those rounds
verified the original paid-revenue E2E through the real Accept button,
undecided/declined registrations without attribution, and blocked-cookie
banner behavior. Their full suite and build results apply to those earlier
heads, not automatically to this round.

The screenshots were refreshed against this round’s production build at desktop
1440×1000 and mobile 390×844 and visually inspected:

- [Desktop](consent-desktop.jpg)
- [Mobile](consent-mobile.jpg)

No PR merge, auto-merge, release promotion, or hosted-check wait is performed.
