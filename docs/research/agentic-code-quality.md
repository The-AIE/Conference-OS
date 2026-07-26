# Research: Agentic Code Quality (2026-07-26)

Audience: Mark + implementers (Codex preferred). This is research and gap
analysis, not a merge. Executable work packages live in
`docs/design/agent-quality-contract.md`.

## Thesis

Agentic coding needs **more rigor, not less**. Speed amplifies good design and
bad decisions. Quality is not a post-hoc review step — it is the **outer
harness** that makes agent velocity safe.

Industry framing (Thoughtworks / LangChain): **Agent = Model + Harness**. The
harness has two control directions:

| Control | When | Job |
|---|---|---|
| **Feedforward (guides)** | Before the agent acts | Raise odds of a good first attempt |
| **Feedback (sensors)** | After the agent acts | Self-correct before humans see it |

And two execution types:

| Type | Cost | Reliability | Examples here |
|---|---|---|---|
| **Computational** | Cheap, every commit | Deterministic | `tsc`, vitest, prisma generate, axe, preflight |
| **Inferential** | Expensive, PR/stable head | Probabilistic | Cross-vendor review, Tier C adversarial lens |

**Rule:** keep quality left. Fast computational sensors in the edit loop;
heavier inferential sensors only on a stable exact head.

## Industry patterns that matter (2026)

Sources summarized (not exhaustive): Thoughtworks harness engineering, CodeScene
agentic patterns, OpenAI harness engineering notes, Armin Ronacher agentic
coding recommendations, Anthropic 2026 agentic coding trends, multi-agent
isolation / worktree practice, ConferenceOS fleet doctrine.

1. **Never let an agent grade its own homework.** Cross-vendor review (writer ≠
   reviewer platform) catches family blind spots. Agentic quality control —
   agents reviewing AI output for security, architecture, and quality — is
   becoming standard.
2. **Verification is the loop.** Type errors, test failures, and static analysis
   are the primary signal, not transcript confidence. PASS must be falsifiable.
3. **Healthy, simple code is AI-ready code.** Low maintainability raises defect
   rates and token burn. Prefer plain functions, local authz checks, stable
   ecosystems, and continuous “expand AI-ready surface” refactors over cleverness.
4. **Isolation + small scope.** One worktree per mutating agent, disjoint file
   scopes, merge-first brakes. Parallelism without isolation corrupts state in
   seconds.
5. **Specs and tests before code.** “Works” means “passes an executable
   contract.” Coverage is a **regression** signal (do not let agents delete
   tests to go green), not a vanity percentage.
6. **Steer the harness when the same failure repeats.** Fix the PR, then write
   the rule into preflight/tests/skills once — do not re-scold the next agent
   with a longer essay.
7. **Context rot is real.** Bound sessions; checkpoint by SHA; one issue → one
   PR → exit. Mega-coordinators burn tokens and ship nothing (see efficiency
   runbook Hermes sample).

## What ConferenceOS already has (do not rebuild)

| Pattern | Where it lives |
|---|---|
| Outer instructions | `AGENTS.md`, `docs/CODEX-HANDOFF.md`, fleet card |
| Deterministic preflight + dispatch | `scripts/agent-preflight.mjs`, `agent-dispatch-packet.mjs` |
| Worktree + claim protocol | `docs/concurrent-agents.md`, `docs/active-work.md` |
| Spec → implement → adversarial | `docs/testing-strategy.md`, `docs/runbooks/agent-qa-playbook.md` |
| Exact-head merge gate | `docs/runbooks/merge-cadence.md` |
| Cross-vendor doctrine | Fleet card, PR template adversarial reviewer fields |
| Cost / context bounds | `docs/runbooks/agent-efficiency.md` |
| Production schema guard | `scripts/build.mjs`, `docs/DEPLOYMENT.md` |
| Multi-lens review skills | `.agents/skills/dev-*-reviewer` |

**Implication:** enforce the existing system under load; close the gaps that
still allow silent quality slip when throughput spikes.

## Gaps (why this design exists)

These are the highest-ROI holes relative to the patterns above:

1. **PASS is still social.** Dispatch return format is documented
   (`PASS|FAIL` + SHA/PR/Files/Verify/Blocker) but nothing machine-checks
   worker returns or blocks merge on a incomplete return.
2. **Cross-vendor review is prose, not a gate.** PR template asks for a
   different reviewer; CI does not fail when implementer platform equals
   reviewer platform (or when fields are empty on Tier C).
3. **Spec-todo discipline can be gamed.** Policy says todos only go down in
   feature PRs; CI does not enforce delta or “new-spec” labeling.
4. **Behavioral regression protection is incomplete.** Agents under pressure
   can weaken tests; no changed-file coverage delta or “deleted test without
   issue link” check.
5. **Mistake → harness write-back is informal.** Repeated failures are fixed
   in PRs but not always encoded into preflight or a one-line AGENTS rule.
6. **AI-ready surface is not scheduled.** Pure extractions (e.g.
   `parse-time-range`) work when they happen; there is no small continuous
   refactor wave measured by rework rate / time-to-green.

## Operating rhythm (keep moving without lowering the bar)

### Layer A — always on (no model)

- One issue → one worktree → one PR → exit; ≤3 mutating lanes.
- Merge-first: land automated-gate-ready PRs before opening net-new lanes.
- Commit boundary: `prisma generate`, `tsc --noEmit`, focused tests,
  risk-appropriate lint.
- Hot files serialized (schema additive-only; package.json own commit;
  generated barrels via generators).
- Live status via `generate-status.mjs` + preflight — never onboard on stale
  committed STATUS prose.

### Layer B — per PR (scales with risk)

- Feature: spec todos down; bugfix ships regression test same commit.
- UI/routes: focused tests + stable-head Playwright/axe + preview journey.
- Tier C: different platform adversarial review; refutation tests or
  documented “not refuted after N attempts.”
- Schema: nonprod drift → serialized merge → guarded Production apply only.

### Layer C — human / merge captain

- Product intent, hard blocks (secrets, pricing, legal, schema, Production
  writes), final exact-head merge, harness steering when failures repeat.

## Quality-left timing

| When | Run |
|---|---|
| Edit loop | Focused unit/spec tests only |
| Commit | `tsc` + generate + focused tests |
| Stable head | Full build, e2e, Lighthouse (when path-relevant), preview journey |
| Tier C | Adversarial / security / money / consent lens |
| Daily | Health signals + merge-cadence report |
| Pre-event | Scale acceptance gate |

## What not to do

| Trap | Why |
|---|---|
| Skip tests “until later” | Agents erase the next iteration’s safety net |
| Same platform implements and reviews | Shared blind spots; false PASS |
| Multiple agents, one checkout | State corruption in seconds |
| Giant instruction files without executable checks | Ignored under load |
| Dep upgrades “because the agent can” | Breaks stable patterns agents rely on |
| Success = LOC / PR count | Optimizes thrash, not Production confidence |
| Mega-coordinator owns the merge train | Context rot + cost, zero merges |

## Pointers

- Work packages for Codex: `docs/design/agent-quality-contract.md`
- Efficiency / routing (existing): `docs/runbooks/agent-efficiency.md`
- QA roles and adversarial prompts: `docs/runbooks/agent-qa-playbook.md`
- Merge gate: `docs/runbooks/merge-cadence.md`
