# Issue #529 verification

## Initial implementation evidence

The following initial checks predate fix round 1; current results are below.

Application code revision: `d3be8dbfb87a470edc55bcd719cbdd059b7711b5`.
The later evidence commit contains only this report and browser screenshots.

## Red-first checks

Production modules from `origin/main` at
`dc0f57d47c6f6f72af6362d2dedc98be4bcda798` were temporarily substituted for the
resumed implementation and restored in a `finally` block. The four #529 suites
reported **15 failures, one pass, and six name-filtered skips**:

- Browser: a tracking fetch occurred before consent; no server-visible choice
  cookie was published.
- API: a denied/absent/malformed choice still minted visitor and UTM cookies;
  the request after withdrawal made a second PageView write.
- Registration: the returned payload included historic visitor/click IDs and
  submitted UTMs without consent.
- Middleware: unconsented campaign landings minted identifiers; withdrawal did
  not expire the old identifier on a bare navigation.

The additional legacy-localStorage test separately failed against the same
baseline. The policy revision assertions failed before the two templates were
dated November 30. The declaration guard and its new exact-pair test failed
before the approved hash entry was added.

## Regression coverage

Run these eight files with `npx vitest run --maxWorkers=2`:

- `tests/unit/analytics-tracker-consent.test.ts`
- `tests/unit/track-route.test.ts`
- `tests/unit/campaign-landing-attribution.test.ts`
- `tests/unit/tracker-consent-middleware.test.ts`
- `tests/unit/marketing-consent.test.ts`
- `tests/unit/event-layout-marketing-consent.test.ts`
- `tests/unit/tracker-consent-policy.test.ts`
- `tests/unit/middleware-routes.test.ts`

Result: **204 passed**. The policy snapshots pin complete rendered fallback
text; date assertions pin the revision. The middleware import guard is unchanged.

## Declaration-guard proof

`scripts/check-middleware-split.mjs` adds only the exact before/after SHA-256
pair for `captureMarketingAttribution`. Its test uses literal declarations and
rejects subsequent changes to consent, cleanup, lifetime, the baseline, and
added/duplicate declarations. All 11 declaration tests pass.

Temporarily replacing the exact-pair check with a declaration-name waiver made
`only the exact consent-gated attribution declaration is accepted (#529)` fail
with `expected: 'mismatch'`, `actual: 'ok'`. The guard was restored. This manual
mutation proof **passed**.

The CI-style invocation of `agent-mutation-proof-execute.mjs` returned exit 0
but **SKIP**, with `No guard/sensor file changed.` Its classifier does not
recognize `check-middleware-split.mjs`; this is not an automatic mutation pass.
No classifier expansion or other adjacent guard change was made in this issue.

## Gates

- Prisma generation and TypeScript: passed.
- Lint at 6 GiB: passed, zero errors and 133 warnings; none in changed files.
- Unit/spec suite on the final code commit: 978 files passed; 16,358 tests
  passed and 15 existing TODOs.
- All script tests, concurrency two: 1,822 passed, one skipped, zero failures.
- Production build: passed with a deliberately unreachable loopback database
  URL. Expected Prisma connection errors used existing fallback behavior.
- No integration test changed and no PostgreSQL instance was started.
- DCO and test-integrity checks: passed. Three intentional title changes are
  declared under #529; no test was removed or skipped.

## Browser evidence

At both 1440×1000 and 390×844, Chromium observed zero tracking requests before
consent, two consented page requests, and zero additional requests after
withdrawal. The new choice was present in the next HTTP request; current landing
UTMs/click IDs were sent only after acceptance. Withdrawal cleared all visitor
and UTM cookies. A direct denied POST returned 204 without setting cookies.

- [Desktop screenshot](consent-desktop.jpg)
- [Mobile screenshot](consent-mobile.jpg)

This local
check uses the production build without a database or Clerk keys; it verifies
browser requests, choice persistence, and middleware cookie behavior. Positive
PageView persistence and registration joins are asserted at their Prisma seam
in the unit tests, not claimed as live-database checks.


## Fix round 1 — 2026-11-30

Merged current `origin/main` before editing. All new commits, including the
merge, use the configured repository identity, DCO sign-off, and final
`Agent-Vendor: codex` trailer. No schema, workflow, scanner exception, or
dependency changed.

### Changes and red-first evidence

- The hosted attribution E2E timed out waiting for `/api/track` before consent.
  It now clicks **Accept** in the real banner before awaiting tracking and
  checks the actual consent, visitor, and UTM cookies. Every existing paid
  revenue assertion remains unchanged.
- New undecided and declined E2E cases submit campaign parameters and all
  supported click IDs, complete a free registration, and assert no tracking
  requests, attribution cookies, PageViews, or registration attribution.
- Blocked-cookie Decline and unconditional footer preferences assertions
  failed before the UI changes. An undecided visitor can dismiss the prompt
  in memory; the authoritative consent read remains null, so tracking stays
  off. Failed withdrawal of an existing grant still leaves the prompt open.
- A separate cookie-expiry test failed with the overly broad dismissal state;
  only a blocked-cookie Decline now dismisses independently of the cookie.
- All eight new shared-helper assertions failed before implementation. The
  middleware, route, and registration helper now share `hasMarketingConsent`;
  both expiration loops share `TRACKING_COOKIE_NAMES`. Route cleanup remains
  intentional protection for direct handler invocation without middleware.
- The declaration test failed before updating the exact approved after-hash.
  Negative cases reject an unconditional gate, omitted cookie cleanup,
  inverted conditions, changed lifetime, altered baseline, and extra or
  duplicate declarations. Replacing the hash comparison with a name-only
  exemption caused the exact-pair test to fail; the guard was restored.
- Removed the unused tracker-presence context and props. Cookie preferences
  are always available because public pages always mount the first-party
  tracker.
- The complete cookie-policy snapshot failed when the wording changed and
  was then reviewed and updated. It now says **up to** one year and explicitly
  describes Safari's possible seven-day cap and renewed consent requirement.
  The organizer guide also explains that navigating away before accepting
  loses the original URL's UTMs and click IDs. No pre-consent landing buffer
  or server-set consent cookie was introduced.

### Clerk error investigation

Hosted run `46503983319`, job `142149421260`, identifies
`src/app/(public)/partner-onboarding/redeem/redeem-client.tsx` in the throwing
SSR chunk. `PartnerOnboardingRedeemClient` calls `useUser` even when the
unconfigured `ClerkProviderWrapper` omits the provider. That client, its page,
the provider wrapper, and the root layout have no diff against `origin/main`.
The marketing consent hook uses only its external cookie store and has no
Clerk dependency. This is an existing partner invitation error, not a tracker
mounting regression; unrelated auth code was left unchanged.


### Fix-round validation

- `npx prisma generate`: passed.
- `npm run typecheck:ci`: passed on the final source.
- `NODE_OPTIONS=--max-old-space-size=6144 npm run lint`: passed, zero errors
  and 133 existing warnings. The first run caught an unawaited React `act`
  promise in the new test; it was corrected before the passing run.
- `npx vitest run --maxWorkers=2`: 983 files passed; 16,448 tests passed,
  15 existing TODOs.
- `node --test --test-concurrency=2 scripts/*.test.mjs`: 1,861 passed,
  one skipped, zero failures; every script test file included.
- `npm run build` with a 6 GiB heap and a migrated, seeded PostgreSQL 16
  database bound to loopback: passed. No Clerk or mail keys configured.
- `npx playwright test tests/e2e/marketing-attribution.spec.ts
  --project=desktop-chrome --workers=1`: all three attribution cases and the
  setup test passed (4 total, 11.2 seconds), against `next start` on port 3529.
  These are real database persistence and registration checks, including
  the original paid revenue assertions. Neither negative case emitted a
  browser page error.
- Desktop 1440×1000 and mobile 390×844 screenshots were refreshed from the
  built `/cookies` page and visually inspected; both show the real banner.
- Declaration guard: 11 passed; the name-only exemption mutation was killed.
- DCO is checked with resolved base/head SHAs before each push. The supplied
  literal `HEAD` argument is rejected by this checker with its usage message.

Hosted checks and independent maintainer/privacy review remain pending; this
lane does not merge the PR or enable auto-merge.


## Fix round 2 — 2026-12-01

Merged `origin/main` at `597d0806f474891a5fd4ac1267934ae8d6de707d` before
editing. Read the entire Grok review and all six owner review threads; the
threads were already resolved. Both Medium findings are fixed; no High,
Medium, or Low finding is deferred or refuted.

### Changes and red-first evidence

The browser, tracking API, middleware, and registration helper now share one
raw-cookie parser. Exactly one literal `marketing-consent=granted` grants
consent. Duplicate cookies (either order, including repeated grants), percent
encoding, missing, malformed and unknown choices do not grant consent.
Real NextRequest route and middleware regressions reject these headers;
registration tests prove no historic identifiers or submitted UTMs are joined.
Before the fix, four suites reported **16 failed | 59 passed**.

The cookie policy now describes actual blocked-write behavior. Without a
saved choice, Decline dismisses the mounted prompt without granting tracking;
Accept leaves it open. Failed changes of a saved choice keep that choice and
the prompt open. Both legal policies qualify withdrawal on persistence. Full
rendered-text snapshots failed before these corrections and pass afterward;
the revision date is December 1. The organizer guide describes these limits.

The middleware declaration guard retains one exact before/after hash pair.
Mutation classification adds only two exact paths, with negative tests for
neighboring paths. An initial executor attempt returned `ERROR: no-mutants`
for hash-only edits. The parser's conditions are now mutation subjects.
After adding an assertion distinguishing declined from undecided, the
CI-style executor reported `MUTATION_PROOF_VERDICT=KILLED`: all three condition
mutants killed, no survivors. A separate declaration-name-only waiver caused
two expected exact-pair test failures (#529 and #518); the restored guard
passed all 12 tests. The historical declaration baseline is reachable from
`origin/main`. Final-head mutation proof and remote SHA are recorded in the PR.

### Local verification

- Prisma generation and typecheck passed.
- Lint at 6 GiB passed: zero errors, 133 warnings. The final exact-path unit
  expectation also passed targeted lint.
- Full Vitest suite, two workers: **984 files; 16,531 passed, 15 TODOs**.
- All script tests, concurrency two: **1,864 passed, one skipped, zero failures**.
- Production build passed with a migrated disposable PostgreSQL 16 database
  bound to loopback. No schema, workflow, dependency, or scanner exception changed.
- A live API probe sent 12 absent/invalid/ambiguous consent headers: all
  returned 204, minted no visitor/UTM cookies, and stored zero PageViews.
  The exact granted header minted a visitor cookie and stored one PageView.
- Production-browser tests at 1440×1000 and 390×844 confirmed blocked Decline
  dismisses the prompt, blocked Accept keeps it open, and neither writes a
  consent cookie. Both screenshots were refreshed and visually inspected.
  The initially assumed `/opt/pw-browsers` location was absent; the successful
  run used the already-installed default browser cache.
- Attribution Playwright suite: **4 passed (12.4 seconds)**, including setup,
  original paid-revenue assertions, and undecided/declined registration flows.
  These checks exercised real database persistence against `next start`.

Every new commit in this round is signed off and ends with
`Agent-Vendor: codex`. The inherited, already-pushed `0a008791` has its sign-off
after its vendor trailer; it remains unchanged to preserve pushed history.
DCO passes the whole PR range. The checker rejects literal `HEAD` with
`Usage: node scripts/check-dco.mjs <base-sha> <head-sha>`; successful runs use
resolved base and head SHAs. Hosted checks are not awaited; no merge or
auto-merge is performed.

| Finding | Outcome | Evidence |
|---|---|---|
| Grok Medium: blocked-cookie policy disagrees with Decline dismissal | Fixed; policy distinguishes no saved choice, failed Accept, and failed changes of saved choices. Withdrawal prose now requires a persisted decline. | `src/app/(public)/cookies/page.tsx:117`; full policy snapshots and blocked-write banner tests |
| Grok Medium: decoded/duplicate consent can grant a non-choice | Fixed; one raw-cookie parser rejects encoding, duplicates, missing, unknown and malformed choices. API, middleware, and registration use it. | `src/lib/marketing-attribution.ts:10`; browser, route, middleware and registration regressions |
| mrhinkle: revenue E2E must accept consent | Prior fix retained; Accept is clicked and original revenue assertions remain. | `tests/e2e/marketing-attribution.spec.ts:66` |
| mrhinkle: Safari lifetime claim | Prior fix retained; policy and guide disclose the possible seven-day cap and renewed choice. | `src/app/(public)/cookies/page.tsx:153`; `docs/user/outreach-reporting-how-to.md` |
| mrhinkle: blocked Decline must dismiss | Retained; local dismissal never grants consent; failed withdrawal keeps the saved grant visible. | `tests/unit/marketing-consent.test.ts:559` |
| mrhinkle: campaign lost before acceptance | Prior documented limitation retained; only current URL is captured after acceptance. | `docs/user/outreach-reporting-how-to.md` |
| mrhinkle: shared gate/cookie list | Shared raw-cookie parser and `TRACKING_COOKIE_NAMES` used throughout; API cleanup intentionally also covers direct handler invocation. | `src/app/api/track/route.ts:65`; `src/lib/middleware/attribution.ts:27`; `src/lib/marketing-attribution-server.ts:23` |
| mrhinkle: dead tracker-presence plumbing | Prior removal retained; public Cookie preferences remains unconditional. | `src/components/analytics/cookie-preferences-button.tsx:10`; standalone rendering test |

## Review findings not changed

No High or Medium finding is refuted or deferred. Grok reported no Low findings.
All six GitHub review threads were already resolved when this round started.
The owner-requested behaviors remain implemented or explicitly documented above.
