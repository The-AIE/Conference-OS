# Testing Strategy — Making Conference OS Bulletproof

The harness ships in the repo (this doc describes what exists and what agents must extend). Philosophy: **tests-from-spec** — every feature spec line becomes a `test.todo` before implementation starts; the implementing agent turns todos red→green; a feature with unexplained todos does not merge.

## Layers

| Layer | Tool | Lives in | Runs | Gate |
|---|---|---|---|---|
| Unit (pure logic) | Vitest | `tests/unit/**` | PRs that change code or tests (PR lane, about 10 minutes in CI; docs-only PRs skip it, see "Lanes and timing") and nightly (full lane) | 100% pass |
| Spec suites (executable contracts) | Vitest `test.todo` → real | `tests/spec/**` | every PR | no `.only`; todo count must go DOWN in feature PRs |
| Integration (routes/services + DB) | Vitest + throwaway PostgreSQL | `tests/integration/**/*.{test,integration}.ts` via `vitest.integration.config.ts` | every PR, CI job `integration` (no fast-lane skip) | pass; see "Integration layer" below |
| E2E + accessibility | Playwright + axe-core (critical/serious = fail; `public-contrast.spec.ts` also fails on incomplete contrast checks) | `tests/e2e/**` | PRs with e2e-relevant changes (`detect-e2e-paths`), after build | pass |
| Real-session authz matrix | Playwright + isolated Clerk test instance (`AUTHZ_REQUIRE_REAL_CLERK=1`) | `tests/e2e/authz-route-guard-matrix.spec.ts` | protected lane: schedule + workflow_dispatch + main push on auth paths (`.github/workflows/clerk-authz-matrix.yml`, env `clerk-authz-ci`) | pass; missing secrets fail the lane (never skip). Secret-free PR CI still skips authenticated rows — see `docs/runbooks/clerk-authz-ci.md` (#690) |
| Core Web Vitals / SEO / a11y budgets | Lighthouse CI (`lighthouserc.json`) | CI after boot | every PR | perf ≥0.85, a11y ≥0.95, SEO ≥0.95, LCP ≤2.5s, CLS ≤0.1 |
| Load (broadcast spike, 9am-keynote) | k6 (Phase 10) | `tests/load/**` (`event-day-spike.js` + `docs/runbooks/load-test.md`, #100) | pre-ship + pre-event | documented thresholds; B29 bar = `docs/runbooks/scale-acceptance-gate.md` + `tests/load/scale-acceptance.thresholds.json` (#452). Pagination criterion enforced by `scripts/scale-bar-check.mjs` + tests (issue #1048). |
| Security | ZAP baseline + auth-matrix suite + IDOR sweep | Phase 9 | pre-ship + monthly | zero high findings |
| Runtime | `/api/health` + `/organizer/health` (F-42) + bootstrap doctor | prod | continuous | alerting |

## Lanes and timing

The Vitest suite has two lanes. `tests/lanes.mjs` defines both, and
`tests/unit/test-lanes.test.ts` checks the contract.

- **PR lane** (`npm test`, the `quality` job). Everything runs except files
  listed in `NIGHTLY_ONLY_FILES`. Generated corpora that are cheap to sample
  run a fixed slice through `corpusSize(full, pr)`; for example
  `data-subject-phone-unicode.test.ts` checks the first 1,344 of each
  4,000-entry seeded partition, one full cycle of its generated shapes.
- **Nightly lane** (`npm run test:nightly`, `.github/workflows/nightly-tests.yml`
  at 07:17 UTC and on manual dispatch). It sets `COS_TEST_LANE=nightly`, which
  runs the full corpora and every `NIGHTLY_ONLY_FILES` entry.

`NIGHTLY_ONLY_FILES` is empty. A file may move there only when it is slow
and duplicates coverage the PR lane keeps. A file whose path matches
`PR_PROTECTED_PATTERNS` (payments, discounts, inventory, ticket transfer,
idempotency, auth and permissions, data-subject rights, consent, privacy,
encryption and secrets) cannot move, and the suites named in
`REQUIRED_PR_SUITES` must exist. Expensive money, auth and privacy checks
are made cheaper in place instead: the `requireAdmin` ESLint ratchet runs
only its two rules without the type-aware program, and the public client
model guard compiles each model's wrapper fixtures as one program.

The `quality` job also has a changed-files lane: `scripts/quality-fast-lane.mjs`
skips the unit step for docs-only diffs and runs only the changed test files
plus a smoke set for `tests/**`-only diffs. Any `src/`, `prisma/` or config
change runs the whole PR lane, and so does a change to `nightly-tests.yml`,
so the lane contract test sees every edit to the nightly wiring. There is deliberately no import-graph test
selection for source changes; a missed edge would be a false green on the
paths this suite exists to protect.

### Workers

Vitest defaults to `availableParallelism() - 1` workers, which is one worker
on this private repository's 2-vCPU `ubuntu-24.04` runner. `vitest.config.ts`
sets a floor of two. Workers spend much of each file waiting on module
transforms from the main process, so a second worker on two CPUs nearly
halves wall time. Measured on 2026-12-07 with the suite pinned to two CPUs
(`taskset -c 0,1`):

| Run | Workers | Wall time | Peak RSS |
|---|---|---|---|
| `main` before this change | 1 (default) | 712s | — |
| PR lane | 1 | ~615s | — |
| PR lane | 2 (new default) | 375s | 4.4 GB |
| PR lane | 3 | 372s | 6.8 GB |

In CI the `Unit + spec tests` step took 638–1,193s (median about 925s) over
eight `main` runs before the change, and 571s and 583s on the first two runs
with two workers; runner speed varies by about 2x between runs. A third
worker gains nothing and approaches the runner's 7 GB, so do not raise the
floor without measuring memory. Two workers and the main process share two
CPUs, so the default `testTimeout` is 20s instead of Vitest's 5s. A test
that spawns processes or parses the whole tree should still set its own,
longer timeout.

### Writing tests that stay fast and stable

- Assert behavior, not source text. A regex over a component's source
  passes when the class is renamed, wrapped or composed, and it can pass by
  accident (`\binvert\b` does not match `_invert(1)`). Render the component
  and assert on the DOM, or check the rendered page in Playwright.
- Check color contrast in the browser. `tests/e2e/public-contrast.spec.ts`
  runs axe over the public header and footer on every viewport through the
  shared oracle in `tests/e2e/helpers/volunteer-contrast.ts`. Theme math over
  `node_modules/tailwindcss/theme.css` stays only for chrome and theme
  presets that no seeded page renders (the parent-site bar, the Broadside
  footer, and the event theme presets other than the seeded one).
- Source scans remain the right tool for architectural, privacy, auth and
  brand-leak guards (for example `public-client-model-guard`,
  `parent-site-appearance`, `registration-answer-writers`). Keep them to one
  pass over the tree per file.
- Tests that read pinned commits use `scripts/lib/pinned-history.mjs`. They
  skip in a shallow clone and fail under `CI=true`, so CI cannot pass by
  skipping them. Frozen export surfaces live in fixtures; the git lookup is a
  cross-check, not the source of truth.
- Fixture repositories inherit no global git config (`GIT_CONFIG_GLOBAL` is
  `/dev/null` in Vitest), and shell snippets that classify input set
  `LC_ALL=C` so bracket ranges do not depend on the host locale.
- Do not assert on a child process's TAP or reporter output. Import the
  module and assert on its result.

## Integration layer

`tests/helpers/postgres-harness.ts` starts a private PostgreSQL on `127.0.0.1` and a free port, creates `conference_os_test`, and applies `prisma/migrations` with `npx prisma migrate deploy`. It does not read `DATABASE_URL`, `DIRECT_URL`, or any other ambient datasource. `COS_REQUIRE_POSTGRES` is the exact string `1`, read when the suite is registered. Any other value, including `true`, does not require PostgreSQL.

Local command (PostgreSQL server binaries required: `pg_config`, `initdb`, `pg_ctl`, `postgres`, `pg_isready`, and `createdb`, resolved through `pg_config --bindir`). On Debian or Ubuntu: `sudo apt-get update && sudo apt-get install -y postgresql-16`, then put that bindir on `PATH`. Without those binaries, run the command only in CI.

```bash
npm ci
npx prisma generate
COS_REQUIRE_POSTGRES=1 npx vitest run --config vitest.integration.config.ts --reporter=verbose
```

The integration config overrides `test.include`, runs one file at a time, and exits non-zero when Vitest collects zero tests or reports a skipped, todo, or pending test. A missing binary with `COS_REQUIRE_POSTGRES=1` fails the suite. The same variable unset skips the suite locally. CI sets `COS_REQUIRE_POSTGRES=1` in the `integration` job and installs PostgreSQL there. That job has `contents: read` only, no secrets, and no network database.

The six `tests/unit/*-postgres.test.ts` suites (`contact-form-intake`, `crm-event-scope`, `crm-people-query`, `crm-sponsorship-workspace`, `people-email-match`, `verified-email-claim`) keep their own `initdb` bootstrap until they are migrated. Specs written after this layer use `COS_REQUIRE_POSTGRES`, not a per-suite variable.

`tests/integration/volunteer-privacy.integration.ts`, `volunteer-program.integration.ts`, and `volunteer-purge.integration.ts` are standalone proof scripts. The integration config excludes them. Importing one calls `process.exit(1)` unless `DATABASE_URL` is that script's exact disposable proof URL (`volunteer_dev` at `127.0.0.1:56327`). Captured 2026-11-24:

- `volunteer-privacy proof refused: DATABASE_URL is missing.`
- `volunteer-program proof refused: DATABASE_URL is missing.`
- `volunteer-purge proof refused: DATABASE_URL is not the disposable volunteer purge proof database.`

## Lighthouse CI stability

During the local edit loop, run focused tests for the changed behavior. Do not
run Lighthouse or repeat authenticated browser setup after every edit or local
commit. Run the complete hosted ladder once the branch has a stable,
review-ready exact head. A later push or relevant Preview environment change
invalidates that evidence and requires a new exact-head run. These checkpoints
save time; they do not change the final merge requirements.

The workflow owns the production server lifecycle; `lighthouserc.json` must not
start a second server on the same port. Before collection, CI requests both
audited routes once to populate the Next.js ISR cache, pins Lighthouse to the
Chromium revision installed by Playwright, and validates the checked-in config
with `lhci healthcheck`. The pinned Linux browser uses `--no-sandbox` because
GitHub's Ubuntu AppArmor policy disables the required user namespace; no other
Chrome or Lighthouse throttling setting is changed. Each route is collected
five times. Assertions retain LHCI's existing optimistic aggregation so one
slow shared-runner sample cannot fail an otherwise compliant build; the
performance floor remains 0.85 and the LCP warning budget remains 2.5 seconds.

The five-run collection is the retry boundary. A rerun is legitimate only for
a documented GitHub-hosted runner or network incident, such as a cancelled job,
Chrome crash, or temporary report-upload failure. Do not rerun a completed
collection merely because a budget failed. A completed failure with all five
samples below a required budget needs a code or asset investigation, even when
the pull request did not intentionally touch the audited pages.

### 2026-07-19 calibration evidence

Run `29669175759` measured the unchanged homepage at 0.57, 0.81, and 0.76.
Its representative report showed an 11 ms server response but 4,322 ms of main
thread work on a host with a 2,328.5 Lighthouse benchmark index. On the same
commit locally, the three-run baseline scored 0.85–0.93 with 1,412–1,503 ms of
main thread work and benchmark indexes of 2,787–2,837.5. The large CPU-work
spread despite a fast server response identifies shared-runner CPU contention,
not application startup, as the dominant false-negative source.

The prior config also launched `npm run start` after CI had already started the
app. The second process failed with `EADDRINUSE`, whose `listen` text matched
LHCI's default ready pattern; LHCI therefore reported that failed process as a
started server. Removing that command makes the workflow the single owner of
server readiness.

Three consecutive five-run collections after the harness change all passed the
required budgets on both routes:

| Collection | `/` performance range | 2026 event performance range |
|---|---:|---:|
| 1 | 0.80–0.89 | 0.91–0.94 |
| 2 | 0.88–0.89 | 0.92–0.94 |
| 3 | 0.89–0.99 | 0.91–0.94 |

Collection 1's single 0.80 homepage sample demonstrates why a larger sample is
needed. The other four samples passed the unchanged 0.85 floor, so LHCI's
existing optimistic assertion correctly classified the collection as clean.

## What exists today (2026-12-07)

Inventory of the suite as it ships on `main`. Counts are reproducible with
the commands shown; re-run them and update this section rather than trusting
the numbers here when they matter. The original 2026-07-17 inventory (one
unit file, two todo-only spec suites, one smoke spec) is superseded by this
section.

### Size at a glance

| Layer | Where | Count on 2026-12-07 | Command |
|---|---|---|---|
| Vitest unit | `tests/unit/**` | 1,034 files; a full run executes 18,541 tests including the spec suites | `find tests/unit -name '*.test.ts' \| wc -l`; `grep -rhoE '^\s*(it\|test)\(' tests/unit tests/spec \| wc -l` |
| Vitest spec contracts | `tests/spec/**` | 3 suites, 13 open `test.todo` (12 SMS router, 1 auth matrix) | `grep -rc 'test\.todo(' tests/spec` |
| jsdom component tests | `tests/unit/**` (per-file opt-in) + `tests/unit/components/` | 110 files opt into jsdom | `grep -rl 'vitest-environment jsdom' tests/unit \| wc -l` |
| Playwright E2E | `tests/e2e/*.spec.ts` | 16 specs across 3 configured viewport projects (several run on desktop only) | `ls tests/e2e/*.spec.ts` |
| Playwright preview smoke | `tests/preview-deploy/*.spec.ts` | 2 specs (routes, checkout) | `ls tests/preview-deploy/*.spec.ts` |
| `node:test` script tests | `scripts/*.test.mjs` | 95 files | `ls scripts/*.test.mjs \| wc -l` |
| k6 load | `tests/load/` | 1 script + thresholds JSON | — |

### Unit layer (Vitest)

Config: `vitest.config.ts`. What it pins, and why:

- `include` is `tests/unit/**/*.test.ts` and `tests/spec/**/*.spec.ts`. There
  are no co-located tests under `src/`.
- Environment is `node` by default. Component tests opt in per file with
  `/** @vitest-environment jsdom */`; most render through the React Testing
  Library harness in `tests/helpers/component-render.ts` (#1157), a few call
  `createRoot` directly.
- `TZ=UTC` is forced in both the config process and workers so date
  assertions cannot become vacuous on a host in the event's zone (#1406).
- `RATE_LIMIT_DISABLED=true` by default; rate-limit suites re-enable it.
- `NODE_ENV` is moved off `production` so React's development build (which
  ships `act`) is the one under test.
- `@prisma/client` resolves to `src/shims/prisma-client.ts`, which re-exports
  the Prisma 7 generated client from `src/generated/prisma`. Most unit suites
  fake the client; the six `*-postgres.test.ts` suites start a real PostgreSQL
  when its binaries are present and skip otherwise.
- `server-only` resolves to an empty module, mirroring Next's Server
  Component condition.
- `allowOnly: false` — a stray `.only` fails CI.
- `maxWorkers` has a floor of two (see "Workers" above).
- `exclude` drops `NIGHTLY_ONLY_FILES` unless `COS_TEST_LANE=nightly`.
- `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1` keep fixture
  repositories independent of the host's git setup.
- Coverage (`npm run test:coverage`, v8) is informational only; see
  "Coverage instrumentation" below. No threshold is enforced.

Helpers in `tests/helpers/`: `component-render.ts` (RTL harness),
`clerk-session.ts` and `clerk-use-user.ts` (fake Clerk auth on the server and
client), `memory-indexeddb.ts` (in-memory IndexedDB for offline-queue suites).

The largest clusters by filename prefix are CRM, event, support, homepage,
public pages, media, MCP tools, spaces, schedule, CFP, session, ticket, seed,
and admin. Pure logic gets extracted from actions and pages into `src/lib`
and unit-tested there; that remains the pattern to follow.

### Spec suites (executable contracts)

`tests/spec/sms-router.spec.ts` (router contract), `tests/spec/auth-matrix.spec.ts`
(role × surface matrix, IDOR seeds, agent-write safety) and
`tests/spec/auth-matrix-offline-queue.spec.ts`. Todos are the contract agents
must implement; a feature PR must drive its todo count down, and the
`Agent quality regression sensors` workflow blocks new todo identities
without a `- New-spec: #<issue>` marker (see below).

### E2E (Playwright)

`playwright.config.ts` runs a `setup` project (`tests/e2e/clerk-global-setup.ts`)
and then `desktop-chrome` (1280×800), `tablet` (820×1180, touch) and `mobile`
(390×844, touch) against a built `next start` on `BASE_URL`. Specs:

| Spec | Covers |
|---|---|
| `smoke.spec.ts` | render, fail-closed auth, axe-core baseline (critical/serious violations fail) |
| `public-contrast.spec.ts` | axe color-contrast over the public header and footer on the org and event home pages |
| `responsive.spec.ts` | layout across the three viewports |
| `internal-links.spec.ts` | internal link integrity on public routes |
| `marketing-attribution.spec.ts` | UTM / attribution capture |
| `group-registration.spec.ts` | group registration flow |
| `ticket-inventory.spec.ts`, `ticket-transfer.spec.ts`, `ticketing-lists.spec.ts` | ticketing inventory, transfer, and list surfaces |
| `authz-route-guard-matrix.spec.ts` | real-session role × route matrix; runs in the protected `clerk-authz-matrix.yml` lane with `AUTHZ_REQUIRE_REAL_CLERK=1`; missing secrets fail, never skip (#690) |

Helpers in `tests/e2e/helpers/` (`authz-fixtures.ts`, `authz-require.ts`,
`authz-session.ts`) carry the authz matrix's fixtures and session plumbing.
CI runs the suite in two shards.

`playwright.preview.config.ts` is a separate deploy smoke (#1289) that runs
`tests/preview-deploy/{routes,checkout}.spec.ts` against the live Vercel
preview URL after the deployment reports READY, one auto-retry max, single
Desktop Chrome project. Its `global-setup.ts` exchanges
`VERCEL_AUTOMATION_BYPASS_SECRET` for a cookie so the header never follows
the checkout test to Stripe.

### Performance, load, and scripts

- Lighthouse CI (`lighthouserc.json`) runs after the E2E build: performance
  ≥0.85, a11y ≥0.95, SEO ≥0.95, LCP ≤2.5s, CLS ≤0.1, five collections per
  route. Rerun policy is in "Lighthouse CI stability" above.
- k6: `tests/load/event-day-spike.js` with the scale-acceptance bar in
  `tests/load/scale-acceptance.thresholds.json`; the pagination criterion is
  reported by the advisory scanner `scripts/scale-bar-check.mjs` (exits 0).
- CI guard scripts under `scripts/` are themselves tested with `node:test`
  (`scripts/*.test.mjs`, run in the `quality` job). Adversarial fixtures for
  the sensors and Neon rehearsal workflows live in `tests/fixtures/`.
- `scripts/check-source-comments.mjs` parses comments from changed
  `src/**/*.{ts,tsx,js,mjs}` files. The trusted `pull_request_target` workflow
  runs history mode after the existing sensors, with immutable base/head SHAs
  and `GITHUB_TOKEN`. Comparison uses their merge-base, including when the base
  branch has advanced independently. New issue/PR references must resolve in
  this repository; foreign `owner/repo#N` references and review narration fail.
  Lookups are deduplicated across files, limited to four concurrent requests,
  and retry transient failures twice before failing closed.
  The issues endpoint accepts PR numbers with `issues: read`; permission-denied
  HTTP 403 responses fail closed with that guidance. Rate-limit 403, 429 and 5xx
  responses retry with backoff and honor retry headers. HTTP 301 and 410 prove
  the reference existed, without following a transfer or treating it as missing.
  Cleanup branches also run `--mode cleanup` for malformed prose, full untracked
  file scope, and TypeScript-parser comment-strip equivalence. Always pass
  `--base`; add `--head` for committed comparisons, for example:
  `node scripts/check-source-comments.mjs --base origin/main --head HEAD --mode cleanup`.
  Both split guards preserve control comments (ESLint, TypeScript, coverage,
  Prettier, bundler magic comments and pure annotations), including leading and
  trailing trivia. The shared normalizer parses once and compares each directive's
  verbatim text, token position and line attachment. Regression and mutation
  coverage lives in `scripts/source-comment-directive-guard.test.mjs`.
  `DSAR_HISTORY_BASELINE` is empty. Negative tests require all four retired
  DSAR comment exceptions to remain ineligible for exemption by exact text,
  path, and line. The CLI test rejects the retired watchdog review narration.
  All comments undergo the normal history checks.

### Where CI runs each layer

`.github/workflows/ci.yml`:

- `quality`: generated-file checks, doc-fact and bootstrap-doc guards, auth
  import boundary, workflow lint, `typecheck:ci`, `lint`, the fast-lane
  script, `npx vitest run --reporter=verbose`, `node --test scripts/*.test.mjs`,
  `scripts/audit-check.mjs` (blocks on critical advisories only), and
  `check:stale-test-dates`.
- `build-e2e`: fresh Postgres → `prisma migrate deploy` → drift check →
  `npm run seed` → `next build` → Playwright (2 shards) → Lighthouse.
  `detect-e2e-paths` decides whether the job is required for the PR.

`.github/workflows/nightly-tests.yml` runs the nightly Vitest lane on a
schedule with a full clone. It does not repeat the script tests.

Separate workflows guard the tests themselves: `agent-quality-sensors.yml`
(changed-code test ratchet, spec-todo delta, test integrity, mutation-proof
and archive-data claims — see "Agent quality regression sensors"), the
trusted `agent-mutation-proof-verify.yml`, and the advisory
`agent-mutation-proof-execute.yml` (which runs PR-authored code).

### Project-local verification kit

`verification/` is the builder self-check for a running ConferenceOS instance.
`node verification/cli.mjs --help` lists `launch`, `doctor`, `drive <feature-id>`,
`evidence`, `cleanup`, and `feature-map`. `npm run verify` is the same entry.
Affected feature ids from `verification/feature-map/` belong in the acceptance
brief. Builders drive those ids on an owned loopback instance after `doctor`
passes. The committed map exercises the public About page (`public-about`, `GET /about`)
and the no-database health route (`health-readiness`, `GET` and `HEAD /api/health`).
`/about` still renders when the database is unreachable. `/` can return 500 in
that case, so the kit does not treat the homepage as the safe probe.

The kit fails closed on Production database hosts and deployment markers,
ambiguous ownership, shared ports (including the dev port 3111), unsafe
cleanup, and feature-map drift. Cleanup signals only the recorded pid and
keeps the evidence directory. Launch and doctor require the built
`x-conferenceos-revision` header to match the checkout (a stale or unstamped
build is refused); env files follow Next dotenv rules, including inline
comments; UI drives keep Playwright engine, page, selector, and
screenshot-hash evidence after cleanup. `--dry-run` plans durable or external
mutation and does not perform it. Destructive drives refuse without
`--dry-run` and still do not run when it is set.

This self-check does not replace `quality`, `build-e2e-required`, DCO, review
evidence, merge-on-green, the Integration Preview, or an authorized `release`
promotion. Focused kit tests live in `scripts/verification-kit.test.mjs` and
fixtures in `tests/fixtures/verification-kit/`.

### npm scripts

`test`, `test:nightly`, `test:watch`, `test:coverage`, `test:e2e`, `test:load`, `test:lh`,
`check:stale-test-dates`, `check:changed-code-test-ratchet`, `scale:bar:check`,
`verify`.

### Known gaps

- The six `tests/unit/*-postgres.test.ts` suites still bootstrap their own PostgreSQL instead of `tests/helpers/postgres-harness.ts`.
- `tests/integration/volunteer-privacy.integration.ts`, `volunteer-program.integration.ts`, and `volunteer-purge.integration.ts` are excluded from `vitest.integration.config.ts`. They are proof scripts that exit on import unless `DATABASE_URL` is their exact disposable proof URL. See "Integration layer".
- Coverage is not wired into CI (see "Coverage instrumentation").
- The seed configures no parent site and no event header logo, so the
  parent-site bar contrast and the mobile logo cap
  (`public-header-mobile-reflow.test.ts`) are still checked from source and
  theme tokens rather than in the browser.

## Quality audit (2026-09-16)

The first audit of whether existing tests would go red, not just whether tests
exist. Tracker: #2059 (under #1910); spec v2 and full results are on the issue.
Follow-ups: #2060 (coverage gaps), #2061 (confirmed holes in money/auth/consent/
inventory tests), #2062 (drop candidates), #2063 (mutation-testing tooling).

**Method.** The registration oracle was Vitest's JSON reporter (collected
titles), never a grep for `it(` — the latter under-counts `it.each` tables.
Every verdict maps to one collected title. A `KEEP` verdict had to name the
mutant (the one code edit that turns the test red); mutants were then executed
in a scratch worktree. One AI reviewer classified coverage gaps and swept the
287 files that mock or fake the Prisma client; a second, independent reviewer
judged the 12 highest-risk test files; a coordinator merged the results,
stricter verdict winning where the two disagreed.

**Results at `main` adc732fc.**

| Measure | Value |
|---|---|
| Collected cases | 9,417 in 781 files; all green in 97 s |
| Non-UI `src/**` files at 0 % lines | 100 — 83 need a suite, 13 are mocked wherever imported, 4 thin, 0 covered elsewhere |
| Risk files (Stripe webhook/checkout/refunds, data-subject rights, group checkout, ticket inventory/transfer/remaining, authz, api-auth, recording consent) | 173 cases: 81 KEEP (47 %), 38 call-shape-only, 18 weak-assertion, 17 author's-own-example, 14 mock-echo, 4 duplicates |
| Risk-file KEEP mutants executed | 81 of 81 went red |
| Risk-file "weakest three" mutants executed | 33 of 36 stayed green — confirmed holes, listed on #2061 |
| Prisma-mock sweep | 3,210 cases in 287 files: 87 % KEEP claimed; a 5 % sample of KEEP mutants executed — 117 red, 9 green |
| Sweep vs risk-file review on 147 shared cases | risk-file review stricter on 76 |
| Stryker 10 with the Vitest 5 runner | no signal — executed 0 tests per mutant (#2063) |

**What this does and does not prove.** The risk-file verdicts are executed
evidence. The sweep's KEEP outside the sample is a claim with a measured ~7 %
false rate. Coverage stays informational by policy; the audit proposes closing
the NEEDS-SUITE and MOCKED-UNTESTED lists, not a threshold. Re-run the audit
after #2060–#2062 land and record the deltas here.

## Generating complete test coverage ("complete number of tests")

Coverage is generated from three sources, in order:

1. **Spec extraction (Tier A agents, cheap):** for each schema-delta section and spec feature, an agent generates a `tests/spec/<feature>.spec.ts` of todos — one per requirement sentence. The two shipped suites are the template. Target: every §A–§AC section has a spec suite before its phase starts.
2. **Matrix expansion (mechanical):** auth matrix = roles × surfaces × read/write; router matrix = keywords × awaiting_contexts × contact states; feature flags = flag on/off × surface. Agents enumerate the full cartesian product — this is where "complete" comes from, not intuition.
3. **Adversarial generation (Tier C review):** for each merged feature, a reviewer agent is prompted to REFUTE correctness — write the test that breaks it (replay attacks, race conditions, timezone edges, emoji in SMS bodies, 160-char segment boundaries). Surviving tests join the suite.

Rules: no silent caps (if a generator samples, it logs what it skipped); every bug fixed gets a regression test in the same PR; flaky tests are quarantined within 24h or deleted — a red suite nobody trusts is worse than no suite.

### Coverage instrumentation (informational, added 2026-08-03)

`npm run test:coverage` (`vitest run --coverage`, `@vitest/coverage-v8`) is
run locally today — CI's "Unit + spec tests" step still runs plain
`npx vitest run --reporter=verbose`, no `--coverage`. Wiring it into CI is a
tracked follow-up (it needs a `.github/workflows/ci.yml` change, which is a
maintainer decision). Once wired, it will print a line/statement/branch/function
percentage. **This is not the completeness signal above and enforces no
threshold** — a spec/matrix suite intentionally reads as "low coverage" by a
line-counting tool while a formally-specified
requirement it exercises stays fully covered in the sense that actually
matters here. This instrumentation exists to catch the *opposite* blind
spot: a file with no test suite at all, which spec extraction and matrix
expansion can silently miss if nobody wrote the spec section for it in the
first place. Read a low or dropping number as "go check whether this area
has a spec/matrix suite," not as a merge gate — do not add a coverage
threshold to this step without a separate, explicit decision to do so.

## Agent quality regression sensors

The PR-only `Agent quality regression sensors` workflow runs under
`pull_request_target` from the trusted default branch. It installs and executes
the analyzer from the immutable PR base checkout; the separately checked-out PR
head is never installed or executed and supplies Git objects only. The analyzer
compares that exact head with its merge-base against the immutable GitHub event
base. It blocks every new
executable `tests/spec/**` todo identity, including a net-zero title swap,
unless the visible PR body includes `- New-spec: #<issue>`. It also blocks
statically named test or suite definitions that disappear and newly introduced
`skip`, `todo`, or `only` definitions unless the visible PR body includes
`- Test-integrity: intentional #<issue>`. The test-integrity value must match
that declaration exactly; negated or qualified forms do not count. A full
repository issue URL is accepted in place of `#<issue>`; HTML-commented markers
are ignored.

When a guard or sensor file changes, the workflow also requires a
`- Mutation-proof: <what was broken> -> <test file path> #<issue>` marker.
That marker is a stated, reviewable claim that a mutation proof exists; it
does not run the named test inverted and is not itself a mutation proof.
Issue #1487 tracks making the claim enforceable. The label remains
`Mutation-proof` (used in PR bodies and #1485). Scope is the explicit
enforcement-chain paths (`scripts/agent-mutation-proof.mjs`,
`scripts/agent-quality-sensors-lib.mjs`,
`.github/workflows/agent-quality-sensors.yml`) plus basename
`(guard|guards|sensor|sensors)` sources under `scripts/` and `src/lib/`.
Logic moved into a file matching neither is invisible to this check.

The TypeScript-AST inventory recognizes these exact, statically titled shapes:

- bare `test`, `it`, and `describe`;
- `test`/`it` chains composed of `skip`, `todo`, `only`, `concurrent`,
  `sequential`, or `fails`;
- `describe` chains composed of `skip`, `todo`, `only`, `concurrent`,
  `sequential`, or `shuffle`;
- Playwright `test.describe` plus `skip`, `todo`, `only`, `parallel`, or
  `serial`; and
- one curried `each` builder in those chains, including a modifier before or
  after `each`.

Titles must be string literals or no-substitution template literals.
Introduced or removed registrations using identifier/template-expression
titles or computed properties rooted in the global test APIs fail closed and
require the intentional marker because the sensor cannot compare their identity
safely. Transforming a supported registration into any other shape also fails
as a removed definition. Entirely new namespace-aliased test APIs are outside
the inventory; do not introduce them without first extending the sensor and its
fixtures.

These are high-confidence regression tripwires, not proof of behavioral
coverage. Same-title `it`/`test` replacements and moves are recognized. Lower
recognizable assertion counts and new lint, TypeScript, or
coverage-suppression directives are advisory warnings only. Issue links are
syntax-checked traceability metadata, not authenticated approval or proof that
the linked issue authorizes the change. The merging maintainer reviews the issue and
warnings in context and must not describe a clean heuristic result as proof
that coverage stayed equivalent.

## Agentic QA toolchain (suggested)

Short version:

- **Implementers (Tier A/B):** receive the spec suite + exact file list; must end with `npx vitest run` green and todo-count reduced. Cheap models are fine because the tests define done.
- **Reviewer agents (Tier C):** every branch gets (1) a correctness review against the spec suite, (2) an adversarial verify pass (try to construct a failing input), (3) a security lens on any endpoint touched (auth matrix rows for it exist?).
- **Browser verification:** Playwright headless in CI; interactively, an agent
  walks the changed journey once on the stable canonical Preview exact head.
  Capture only evidence allowed by the route's privacy/security boundary; never
  capture auth tickets, cookies, credentials, or customer/Production data.
- **Continuous:** GitHub Actions runs the whole ladder on every PR; Lighthouse budgets stop CWV/a11y/SEO regressions (the About page and all public pages ride these budgets); `npm audit` (via `scripts/audit-check.mjs`) **blocks on critical only** — high advisories are reported as informational by a dated owner decision, not enforced; ZAP baseline scheduled weekly in Phase 9+.
- **Runtime:** `/organizer/health` (F-42) is the deployed twin of `npm run bootstrap` — connectivity + queue depth + webhook failure rates, with alerting so "bulletproof" survives contact with production.

## Durable job crash-resume proof

For a durable job made of more than one external-effect write, a passing unit
suite on the happy path does not prove the job is safe. A crash (process
death, thrown step, or a catch-path write that itself fails) must leave
readers with a consistent world, and a retry must not double-apply effects.

**What the pattern proves**

1. A crash partway through never leaves partial / inconsistent state visible
   to readers (rolled back, uncommitted, or skipped — not half-applied).
2. The job's own tracking record (if any) is still discoverable by a
   stale-job watchdog when one exists — never silently missing, and never
   auto-promoted to a success state the job did not actually reach.
3. Re-running the job after a crash is safe: idempotent, exactly-once
   effects, no silent `"unknown"`-to-`"succeeded"` downgrade.

**When it applies**

Any Inngest function that performs more than one external-effect write
(DB writes across multiple tables/rows, or a DB write plus an external
call) where a partial failure would be observable. A function that is a
single atomic write, or is naturally idempotent with no multi-step side
effects, does not need a dedicated test — document it as N/A with a
one-line reason instead of writing a trivial test.

**The template shape**

Canonical example: `tests/unit/broadcast-delivery.test.ts` (#1720). The
fixture injects a mid-run interruption (half the recipient rows already
`SENT`, or a throw partway through the job's steps), asserts that nothing
beyond that point applied (already-`SENT` rows are never re-sent; later
writes are not visible), then resumes and asserts exactly-once completion
(remaining `PENDING` rows send once; rollup / terminal state is computed
from all rows, not from this-run only). A watchdog, when one exists, is
shown the stuck tracking row (`SENDING` / `PROCESSING`) and must not
manufacture success. Copy that shape; do not invent a new one.

The DSAR erasure job (`eraseDataSubject` in `src/lib/data-subject-rights.ts`,
recovered by `src/inngest/data-subject-request-watchdog.ts`) applies the
same proof at job level: mid-transaction throw → one atomic `$transaction`
rolls back every erasure write (not sequential per-entity transactions) →
the out-of-transaction `PROCESSING` row remains watchdog-visible → the
watchdog flips it to `FAILED` (never `COMPLETED`) → a retry erases exactly
once. That coverage landed in #1725.

**Inventory** (`src/inngest/`, verified with
`git ls-tree -r --name-only origin/main -- src/inngest/`)

| File | Conforming crash-resume test | If no: one-line reason |
|---|---|---|
| `src/inngest/client.ts` | N/A | Inngest client factory — no job, no writes. |
| `src/inngest/functions.ts` | N/A | Function registry. `heartbeat` is a single atomic `DomainEvent.create`. Meetup iCal sync is the Vercel cron `GET /api/meetup/sync`, not an Inngest job (#2004). |
| `src/inngest/broadcast-delivery.ts` | yes — `tests/unit/broadcast-delivery.test.ts` (canonical #1720 fixture) and `tests/unit/broadcast-delivery-inngest.test.ts` | — |
| `src/inngest/data-subject-request-watchdog.ts` | yes — stale `PROCESSING`→`FAILED` flip is `tests/unit/data-subject-request-watchdog.test.ts` (never auto-`COMPLETED`). The erasure *job* this watchdog recovers is `eraseDataSubject` in `src/lib/data-subject-rights.ts`; its crash-resume proof is `tests/unit/data-subject-rights.test.ts` (`eraseDataSubject crash-resume (#1725)`). This issue closes that gap. Do not add a second test of the watchdog's own flip logic. | — |
| `src/inngest/beehiiv-attendance.ts` | N/A | Attendance metric upserts are last-write-wins; a retry overwrites the same session/registration fields. |
| `src/inngest/link-check.ts` | N/A | Crawl / 404-spike reporters; a retry rewrites the same report snapshot. |
| `src/inngest/mcp-synthetic-check.ts` | N/A | Read-only availability probe; no durable multi-write side effects. |
| `src/inngest/meetup-member-sync.ts` | N/A | Idempotent member-link + karma refresh; skip-if-unchanged. |
| `src/inngest/webinar-registrant-sync.ts` | yes — `tests/unit/webinar-registrant-sync.test.ts` (push crash after Beehiiv `addRegistrant`, before `espSynced` persist; resume retries the same `webinarId` + normalized email and persists the identical Beehiiv registrant id from the fake). Pull/daily remains upsert-idempotent. | — |
| `src/inngest/morning-brief.ts` | N/A | Fan-out uses per-recipient Inngest `idempotency` (`event+email+day`); one send per recipient run. |
| `src/inngest/pending-refund-reconciliation.ts` | N/A | Read-only stuck-`PENDING` scan; performs no writes and never auto-resolves. |
| `src/inngest/support-workflows.ts` | N/A | Side effects are claim-keyed (`DomainEvent` + delivery keys); `tests/unit/support-workflows.test.ts` covers idempotent re-alert. |
| `src/inngest/hotel-deadline-reminders.ts` | N/A | One calendar-day match plus per-recipient `sendEmail` idempotency key; naturally no double-send. |
| `src/inngest/session-reminders.ts` | N/A | One signup per function run; Inngest memoizes completed channel steps. |
| `src/inngest/project-task-reminders.ts` | partial — catch-path release yes; process-death-before-catch no | Catch-path (`notify` throw restores `lastRemindedAt` from the stateful row; a retry sends once) is `tests/unit/project-task-reminders-scan.test.ts`. A true process death between the claim commit (~197–213) and the try/catch (~223–255) is not released. Inngest memoizes `stamp-now` (~271), so a retry with the same `now` is skipped by `maySendProjectReminder` until the next classification window. Tracked as #1755. |

## Subject-export PostgreSQL proof

`COS_REQUIRE_POSTGRES=1 npx vitest run --config vitest.integration.config.ts tests/integration/data-subject-export.test.ts --reporter=verbose`
runs the public exporter against migrated PostgreSQL with a one-connection application pool and a separate control connection. The existing CI `integration` job discovers this suite; it is not a standalone script excluded from Vitest. The shared harness creates a disposable loopback server without reading ambient database URLs; the suite creates `dsar_coverage_proof` on that server and validates it with `proofTarget` before migration. The harness requires `pg_config` on `PATH` and resolves `initdb`, `pg_ctl`, and `postgres` from its reported binary directory; CI installs PostgreSQL 16, but the harness does not enforce a major version.

The database proof covers direct email, verified account, owned-parent, outgoing-edge, ordinary actor and historical receipt paths with synthetic rows. It compares exact per-model counts, JSON/CSV output, stored source rows and new keyed receipts, repeats the export, and commits a transfer plus insertion between snapshot discovery and hydration. It also checks live DSAR index validity/definitions and both natural and forced index plans on an analyzed newsletter table. The unit parity suite exercises all 52 personal model policies; the PostgreSQL proof uses representative models and does not claim every model or database locale was tested. The identity provider is substituted with fixed verified account evidence; provider networking is outside this proof.

Foreign rows and strict/shared fields must not contribute foreign identifiers. Subject-authored text and JSON follow the declared verbatim policy, so the tests do not establish universal absence of third-party details from authored content. The artifact and operator guide disclose this limit.

### Local production servers (#534)

`npm start` / `next start` and `node verification/cli.mjs launch` require valid `SECRETS_ENCRYPTION_KEY`
and either `NEXTAUTH_SECRET` or `CLERK_SECRET_KEY` before build and start. Playwright has no `webServer`;
start the server before `npm run test:e2e`. For a disposable local database only, in the same shell:
```bash
export SECRETS_ENCRYPTION_KEY="$(openssl rand -base64 32)"
export NEXTAUTH_SECRET="$(openssl rand -base64 32)"
npm run build
npm start
```

Existing encrypted data requires its original key; the verification launcher inherits configured values.
`scripts/dev/homepage-parity.sh` generates disposable keys once for both snapshots. Hosted keys: #567.

### Split-surface local regression checks (#571)

The helper, fixtures, pins and export/middleware tests are PR-controlled local
regression checks. They provide no independent tamper resistance. An
independently pinned split-surface verifier is a deferred owner proposal, not a
blocker; this change adds no verifier workflow or review gate and changes no
required check or rehearsal pin.

The default baseline is the locally stored `refs/remotes/origin/main` commit,
resolved once per repository per process. Callers may explicitly supply a full
40-character lowercase commit ID through `baseSha`; that is an explicit local
commit, not necessarily origin/main. No open PR, gh, authentication, GitHub event,
rehearsal mount or network is required. Main, new branches and topic branches
use the same contract. A missing local baseline fails with `SPLIT_BASE_MISSING`;
there is no HEAD or worktree fallback. Fetch missing history before retrying.

Both export fixtures must match the selected baseline bytes and the inventory
re-derived from their pinned local pre-split monoliths. The exact pins remain
`9b00d21f8ccb1622334d1146b2f8059b45c7f120` and
`c0bb334addb01272f5a2cf6b48731c9d8080822a`. These governed fixtures require both
non-empty value/type partitions; generic parsers also accept a single partition.
Missing pins fail closed, including in shallow clones. The install-updates CLI
uses `parseTopLevel` directly; provenance tests call `publicSurface`.

The reader checks requested object identity, type and size before using commit,
tree or blob contents, disables replacement refs and lazy fetching, and reads
only the validated local object graph. Middleware enumeration includes nested
TypeScript modules and zero-byte modules in deterministic order. Reads have
4 MiB per-object and 32 MiB aggregate bounds, at most 4096 object requests/tree
entries per operation, and a 32-directory depth limit. Fixed Git argument arrays
have 30-second timeouts. Diagnostics distinguish missing content, malformed
records, wrong types, hash mismatches, size limits and local tool failures without
printing Git stderr, environment values, paths or repository contents. Disposable
repository tests cover local/offline use, exact inventories, mutations, status,
glob isolation and cleanup. They are local assertions, not a trusted verifier.
