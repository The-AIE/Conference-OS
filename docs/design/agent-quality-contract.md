# Design: Agent Quality Contract

**Status:** historical design proposal (2026-07-26). Some runbooks and
platform names cited below described the original author's private agent setup
and have since been removed from the tree; they are kept here as written.  
**Date:** 2026-07-26  
**Research:** `docs/research/agentic-code-quality.md`  
**Owner decision needed:** none for AQ-1–AQ-5 (enforce existing policy); AQ-6–AQ-7 may need Mark if they change merge rules or spend.

## Goal

Turn existing agent quality *policy* into **machine-checkable** feedforward and
feedback so ConferenceOS can keep multi-agent velocity without silent quality
slip. Prefer small PRs. Do not rebuild the harness — extend it.

## Non-goals

- Replacing merge-cadence or exact-head human review.
- Auto-merging Tier C work.
- New third-party SaaS quality products (CodeScene etc.) unless Mark asks.
- Editing files under a live open-PR-body claim that already owns them (the
  `agent-efficiency-harness` claim may own preflight / dispatch scripts —
  coordinate or wait).

## Work packages (implement in order)

Each package is one issue-sized PR. Close criteria are exact. Prefer
`git commit -s` and the normal worktree + claim protocol.

---

### AQ-1 — Harden the worker return contract (dispatch packet)

**Problem:** Return format is text-only; workers can claim PASS without evidence.

**Scope (suggested):**

- Extend the “Return format” block in `buildDispatchPacket`
  (`scripts/agent-harness-lib.mjs`) to require:

  ```text
  PASS|FAIL
  SHA: <40-char or short head>
  PR: <url|none>
  Files: <comma-separated paths>
  Verify: <commands + pass/fail>
  Todo_delta: <spec todos before→after or n/a>
  Tier_C: yes|no
  Reviewer_platform: <ai-agent|human|n/a>
  Blocker: <none or one line>
  ```

- Add a pure validator, e.g. `scripts/agent-return-validate.mjs` (or a function
  in `agent-harness-lib.mjs` + unit tests), that:
  - Accepts stdin or a file path
  - Exit 0 only if `PASS` and required fields present / well-formed
  - Exit 1 on `FAIL` or missing/invalid fields (print one-line reason)
- Unit tests in `scripts/agent-harness-lib.test.mjs` (or sibling `.test.mjs`).
- Point `docs/runbooks/agent-efficiency.md` “Bound each worker” at the
  validator (one paragraph; do not rewrite the runbook).

**Done when:**

- `node scripts/agent-return-validate.mjs` (or exported validate) green on a
  golden PASS fixture; fails on missing SHA / empty Verify / PASS without PR
  when files changed.
- Dispatch packet markdown includes the expanded return format.
- No schema, no deps.

---

### AQ-2 — PR template: implementer ≠ reviewer (exact-head)

**Problem:** Cross-vendor review is doctrine but easy to skip on the PR form.

**Scope:**

- Update `.github/pull_request_template.md`:
  - Implementer platform: `ai-agent | human`
  - Reviewer platform: must differ when Tier is B or C (or always for Tier C)
  - Exact-head SHA of the review (must match “Head SHA” under verification)
  - Link/URL to the review comment
- Keep existing exact-head checkboxes; do not delete them.
- Optionally add a short “Agent quality” subsection pointing at
  `docs/design/agent-quality-contract.md`.

**Done when:**

- Template renders the new fields; wording matches `merge-cadence.md` and
  fleet “never grade own homework.”
- No CI required in this package (CI is AQ-3).

---

### AQ-3 — CI / script check for review identity on Tier C

**Problem:** Empty or same-platform review still merges if humans are tired.

**Scope (minimal, deterministic):**

- Prefer a **script** over a heavy workflow rewrite:
  - e.g. `scripts/agent-pr-review-gate.mjs` that reads PR body (via `gh`) +
    labels and fails if:
    - Tier C indicated (PR body Tier: C, or labels `tier-c` / `Tier C`, or
      paths under known sensitive globs if already defined elsewhere), **and**
    - Implementer platform missing, or
    - Reviewer platform missing / equals implementer, or
    - Review result URL/identity blank
- Wire into CI only if cheap (e.g. job step on `pull_request` when `gh` token
  available). If wiring CI is risky, ship the script + document “merge captain
  runs before merge” and open a follow-up issue for CI.
- Unit-test the pure parsing of PR body fields (fixtures, no network).

**Done when:**

- Script exits non-zero on same-platform Tier C fixture; zero on valid
  cross-platform fixture.
- Document one command in `docs/runbooks/merge-cadence.md` under exact-head
  review (short bullet).

**Out of scope for v1:** blocking all Tier A PRs; inferring platform from git
email alone.

---

### AQ-4 — Spec-todo delta discipline (feature PRs)

**Problem:** Policy says feature PR todos only go down; nothing enforces it.

**Scope:**

- Script (e.g. `scripts/agent-spec-todo-delta.mjs`) that:
  - Counts `test.todo` / `.todo(` in `tests/spec/**` on base vs head (git diff)
  - Fails if count **increases** unless PR has label `new-spec` (or body marker
    `New-spec: true`)
  - Warns (exit 0 with warning) if no `tests/spec` touch and issue is labeled
    feature — optional, do not over-block
- Unit tests with fixture trees or mocked git output.
- Document label `new-spec` in `docs/runbooks/agent-qa-playbook.md`
  non-negotiables (one bullet).

**Done when:**

- Delta up without label → fail; delta down → pass; delta up with `new-spec` →
  pass.
- No schema, no new npm deps if possible (use node:test + git).

---

### AQ-5 — Behavioral gate: do not silently drop tests

**Problem:** Agents under pressure delete or skip tests to go green.

**Scope (lightweight v1):**

- Script or CI step that fails a PR when `git diff` **deletes** lines matching
  test definitions under `tests/**` (`\b(it|test|describe)\(`) **without**:
  - a sibling added regression in the same PR, **or**
  - PR body contains `Test-deletion: intentional` + issue link
- Prefer simple heuristics over full coverage tooling first.
- Optional follow-up (AQ-5b, separate PR): changed-file coverage delta via
  vitest coverage only if already easy; do not add heavy coverage infra in v1.

**Done when:**

- Fixture: delete a test, no marker → fail; delete + intentional marker → pass;
  replace test with stronger test → pass.
- One paragraph in `docs/testing-strategy.md` under philosophy.

---

### AQ-6 — Mistake write-back checklist (docs only)

**Problem:** Repeated agent failures are fixed once but not encoded.

**Scope:**

- Add a short section to `docs/runbooks/agent-qa-playbook.md` (or a new
  `docs/runbooks/harness-steering.md`):

  **When the same failure appears twice:**
  1. Fix the PR.
  2. Prefer a computational sensor (test, preflight rule, script).
  3. Else one short rule in `AGENTS.md` / skill — no essays.
  4. Link the rule from the PR that introduced the second occurrence.

- Add a “Harness steering” checkbox to the PR template After merge section.

**Done when:** docs + template only; no code.

---

### AQ-7 — AI-ready surface: scheduled pure extractions (process)

**Problem:** Agents thrash on large mixed files; pure extractions already work
when done (`parse-time-range` pattern) but are ad hoc.

**Scope:**

- Doc-only process in `docs/design/agent-quality-contract.md` (this file) or
  `docs/runbooks/agent-efficiency.md`:
  - Once per week or when rework rate spikes: open a **refactor-for-agents**
    issue (size S/M), claim one hot file cluster, extract pure helpers + unit
    tests, no product behavior change.
  - Success metrics for the issue: time-to-green for a mid-size related feature
    (qualitative note) and “no behavior change” (tests green, no UI change).
- Do **not** bulk-refactor in this package.

**Done when:** process written; optionally one sample GitHub issue body template
in the doc.

---

## Suggested GitHub issues (for export)

Create with `gh issue create` when ready; labels: `agent-harness`,
`size:S`/`size:M`, milestone active fleet if appropriate.

| ID | Title | Size | Depends |
|----|-------|------|---------|
| AQ-1 | Harden agent dispatch return contract + validator | S | — |
| AQ-2 | PR template: implementer ≠ reviewer platforms | S | — |
| AQ-3 | Script/CI gate for Tier C cross-platform review | M | AQ-2 |
| AQ-4 | Spec-todo delta check for feature PRs | S | — |
| AQ-5 | Fail PR on silent test deletion | S | — |
| AQ-6 | Harness steering write-back checklist | S | — |
| AQ-7 | AI-ready surface weekly pure-extraction process | S | — |

## Implementation notes

1. Read `docs/research/agentic-code-quality.md` once; do not re-research.
2. Check open PR body claims before touching `scripts/agent-*.mjs` — if
   `agent-efficiency-harness` is still live, either wait, coordinate, or only
   land AQ-2/AQ-6 docs first.
3. One package per PR; close with DCO; exact-head gates unchanged.
4. Prefer Node built-ins + existing `node:test` patterns under `scripts/`.
5. Every new first-party `.mjs` gets the standard copyright header
   (`node scripts/add-copyright-headers.mjs`).
6. Cross-vendor review for these harness PRs: implementer ≠ reviewer (practice
   what we enforce).

## Acceptance for the whole program

Program is “landed” when AQ-1–AQ-5 are merged and merge captains actually run
the Tier C review gate (script or CI). AQ-6–AQ-7 are process; mark done when
docs land and at least one harness-steering write-back has used the checklist.

## Related existing docs

- `docs/runbooks/agent-efficiency.md`
- `docs/runbooks/agent-qa-playbook.md`
- `docs/runbooks/merge-cadence.md`
- `docs/testing-strategy.md`
- `docs/agent-harness.md`
- `docs/concurrent-agents.md`
