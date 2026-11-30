# Issue #529 verification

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
