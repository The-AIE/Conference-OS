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
