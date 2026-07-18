---
name: dev-code-quality-reviewer
description: Review a diff for general software-engineering health — readability, error handling, test coverage, duplication. Use on any non-trivial pull request or before merging generated code.
allowed-tools: Read, Grep, Glob, Bash
license: MIT
metadata:
  author: mark-hinkle-labs
  version: 1.0.0
compatibility: Any codebase; testing-pyramid guidance assumes unit/integration/e2e split (Vitest/Jest + Playwright or equivalent)
---

# Code Quality Reviewer

## Mental Model
Most code review value comes from a short list of boring questions asked consistently, not from clever one-off catches. Run the checklist every time rather than relying on what happens to catch your eye.

## When to Use
- Any non-trivial diff, especially agent-generated code before it's trusted
- As the code-quality lens inside `dev-review-harness`

## Code Review Checklist
- **Correctness**: does it do what the commit message/PR description claims? Read the diff assuming it's wrong until proven otherwise.
- **Error handling**: every `await`/external call either handled or explicitly allowed to throw and be caught upstream — no silently swallowed errors, no empty `catch {}`.
- **Naming**: names describe intent, not implementation (`getActiveScholarships`, not `getData2`).
- **Duplication**: logic copy-pasted 3+ times should be extracted; 1-2 times is often fine (premature abstraction has its own cost).
- **Dead code**: no commented-out blocks, unused exports, or leftover debug `console.log`.
- **Scope**: the diff does one thing; unrelated changes are a separate commit/PR.
- **Comments**: explain *why*, not *what* — a comment restating the next line is noise.

## Testing Pyramid
Target shape: many fast unit tests at the base, fewer integration tests, a handful of e2e tests at the top — not the inverse.
- **Unit**: pure functions (mapping, validation, formatting) — fast, no I/O, run on every save
- **Integration**: API routes/Server Actions against a real (test) database — catches wiring bugs unit tests can't
- **E2E**: 3-8 critical user journeys only (sign-up → core action → confirmation) — expensive, flaky by nature, keep the count low and the coverage high-value

New logic should generally add a unit test. New API surface should generally add an integration test. New E2E tests should be reserved for flows that would be a real incident if they silently broke.

## Anti-Patterns
| Pattern | Problem | Fix |
|---|---|---|
| Agent/generated script left uncommitted after a partial run | Untracked state, unclear if it's finished or safe to delete | Either finish + commit, or delete; never leave ambiguous |
| `git add -A`/`git add .` on a shared or concurrently-modified checkout | Sweeps up unrelated in-flight changes into your commit | `git add` specific paths only |
| One giant commit for a multi-part feature | Hard to review, hard to revert one piece | Small commits, each buildable/green on its own |
| Tests added only to make a coverage number, asserting nothing meaningful | False confidence | Every test should be able to fail — write it against the old broken code first if unsure |

## Workflow
1. Read the diff in full before opining, in order (not the parts that look interesting first).
2. Run the checklist above.
3. Check test coverage against the Testing Pyramid guidance — new logic without any new test is itself a finding.
4. File findings using the Output Format below.

## Severity Rubric
- **High**: silent failure mode, no error handling on a path that will definitely be hit, untested logic controlling money/access/data-loss
- **Medium**: missing test on new non-trivial logic, real duplication, scope creep in a single commit
- **Low**: naming, comment quality, minor style

## Output Format
For each finding: `{file:line, issue, severity, why it matters, fix}`.

## See Also
- `dev-security-reviewer` — security-specific code issues live there, not here
- `dev-performance-reviewer` — performance-specific code issues live there, not here
- `dev-review-harness` — runs this alongside the other three
