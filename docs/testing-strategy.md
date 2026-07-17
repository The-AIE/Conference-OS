# Testing Strategy — Making Conference OS Bulletproof

The harness ships in the repo (this doc describes what exists and what agents must extend). Philosophy: **tests-from-spec** — every feature spec line becomes a `test.todo` before implementation starts; the implementing agent turns todos red→green; a feature with unexplained todos does not merge.

## Layers

| Layer | Tool | Lives in | Runs | Gate |
|---|---|---|---|---|
| Unit (pure logic) | Vitest | `tests/unit/**` | every PR, <1s | 100% pass |
| Spec suites (executable contracts) | Vitest `test.todo` → real | `tests/spec/**` | every PR | no `.only`; todo count must go DOWN in feature PRs |
| Integration (routes/services + DB) | Vitest + Postgres (CI service container / Neon branch) | `tests/integration/**` | every PR | pass |
| E2E + accessibility | Playwright + axe-core (critical/serious = fail) | `tests/e2e/**` | every PR after build | pass |
| Core Web Vitals / SEO / a11y budgets | Lighthouse CI (`lighthouserc.json`) | CI after boot | every PR | perf ≥0.85, a11y ≥0.95, SEO ≥0.95, LCP ≤2.5s, CLS ≤0.1 |
| Load (broadcast spike, 9am-keynote) | k6 (Phase 10) | `tests/load/**` | pre-ship + pre-event | documented thresholds |
| Security | ZAP baseline + auth-matrix suite + IDOR sweep | Phase 9 | pre-ship + monthly | zero high findings |
| Runtime | `/api/health` + `/organizer/health` (F-42) + bootstrap doctor | prod | continuous | alerting |

## What exists today (2026-07-17)

- `vitest.config.ts`, `playwright.config.ts`, `lighthouserc.json`, `.github/workflows/ci.yml`
- `tests/unit/parse-time-range.test.ts` — 6 passing tests incl. a property-style check over all 64 archive-fixture sessions (`src/lib/parse-time-range.ts` was extracted from the seeder to be testable — follow this pattern: pure logic gets extracted and unit-tested)
- `tests/spec/sms-router.spec.ts` — 26 todos = the full router contract (keyword priority, double opt-in, rating parse, incident intake, idempotency, signature validation)
- `tests/spec/auth-matrix.spec.ts` — 23 todos = role × surface matrix, IDOR seeds, lead-capture auth, agent-write safety
- `tests/e2e/smoke.spec.ts` — render + fail-closed auth + axe-core a11y baseline (critical/serious violations fail)
- npm scripts: `test`, `test:watch`, `test:e2e`, `test:lh`

CI note: the pipeline is honest about current state — typecheck fails until BACKLOG S-2 lands, which is the point: the workflow defines "green" and stabilize makes it real.

## Generating complete test coverage ("complete number of tests")

Coverage is generated from three sources, in order:

1. **Spec extraction (Tier A agents, cheap):** for each schema-delta section and spec feature, an agent generates a `tests/spec/<feature>.spec.ts` of todos — one per requirement sentence. The two shipped suites are the template. Target: every §A–§AC section has a spec suite before its phase starts.
2. **Matrix expansion (mechanical):** auth matrix = roles × surfaces × read/write; router matrix = keywords × awaiting_contexts × contact states; feature flags = flag on/off × surface. Agents enumerate the full cartesian product — this is where "complete" comes from, not intuition.
3. **Adversarial generation (Tier C review):** for each merged feature, a reviewer agent is prompted to REFUTE correctness — write the test that breaks it (replay attacks, race conditions, timezone edges, emoji in SMS bodies, 160-char segment boundaries). Surviving tests join the suite.

Rules: no silent caps (if a generator samples, it logs what it skipped); every bug fixed gets a regression test in the same PR; flaky tests are quarantined within 24h or deleted — a red suite nobody trusts is worse than no suite.

## Agentic QA toolchain (suggested)

See `docs/runbooks/agent-qa-playbook.md` for the full loop. Short version:

- **Implementers (Tier A/B):** receive the spec suite + exact file list; must end with `npx vitest run` green and todo-count reduced. Cheap models are fine because the tests define done.
- **Reviewer agents (Tier C):** every branch gets (1) a correctness review against the spec suite, (2) an adversarial verify pass (try to construct a failing input), (3) a security lens on any endpoint touched (auth matrix rows for it exist?).
- **Browser verification:** Playwright headless in CI; interactively, an agent with browser tools (Claude in Chrome / Playwright MCP) walks the attendee journey against seeded data and screenshots each step for human review.
- **Continuous:** GitHub Actions runs the whole ladder on every PR; Lighthouse budgets stop CWV/a11y/SEO regressions (the About page and all public pages ride these budgets); `npm audit` fails on high; ZAP baseline scheduled weekly in Phase 9+.
- **Runtime:** `/organizer/health` (F-42) is the deployed twin of `npm run bootstrap` — connectivity + queue depth + webhook failure rates, with alerting so "bulletproof" survives contact with production.
