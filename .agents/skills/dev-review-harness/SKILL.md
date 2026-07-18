---
name: dev-review-harness
description: Run a full multi-lens development review — UI/UX, security, performance, and code quality — on a diff, page, or feature, and synthesize one prioritized report. Use when asked to "review this," "audit the app," "check for errors and UX issues," or before a production deploy of anything non-trivial.
allowed-tools: Read, Grep, Glob, Bash, WebFetch
license: MIT
metadata:
  author: mark-hinkle-labs
  version: 1.0.0
compatibility: Chains dev-ui-ux-reviewer, dev-security-reviewer, dev-performance-reviewer, dev-code-quality-reviewer
---

# Development Review Harness

## Mental Model
One reviewer wearing four hats in sequence tends to lead with whichever hat they put on first and rush the rest. Four independent passes, then one synthesis, catches more — the same reasoning behind `ths-writing-room`'s multi-editor pipeline, applied to code instead of prose.

## When to Use
- "Review this," "audit the app," "check for errors and UX issues," "is this ready to ship"
- Before any production deploy that touches auth, payments, or a new user-facing flow
- As the standing final step after any multi-agent implementation harness (see `docs/agent-harness.md`)

## The Four Lenses (run all four, every time — don't skip one because the diff "looks" UI-only or "looks" backend-only; the lenses regularly find issues outside their obvious domain)
1. `dev-ui-ux-reviewer` — Nielsen's 10 heuristics + WCAG 2.2
2. `dev-security-reviewer` — OWASP Top 10:2025 + Next.js/Clerk-specific auth patterns
3. `dev-performance-reviewer` — Core Web Vitals + Prisma/Postgres query patterns
4. `dev-code-quality-reviewer` — code review checklist + testing pyramid

## Workflow
**Small diff (single PR, one session):** read each of the four SKILL.md files, walk the diff through all four checklists yourself in sequence, synthesize.

**Large change (multi-file feature, prod-impacting, or output of another harness):** use the `Workflow` tool to run the four lenses as parallel agents against the live app/diff, each agent instructed to load and follow the matching SKILL.md, then a synthesis agent merges + dedupes + ranks. This mirrors the `Verify` phase pattern already used in this repo's implementation harness (see `docs/agent-harness.md`) — reuse that pattern rather than inventing a new one.

**Always, regardless of size:** verify a finding against the actual running app/prod (screenshot, curl, query) before reporting it — a finding that only exists in a code read, not in the live behavior, gets flagged as unverified rather than reported as fact.

## Synthesis Rules
1. Dedupe: the same root cause found by two lenses (e.g. a missing auth check that's both a security Critical and a code-quality High) is one finding, tagged with both lenses, not two.
2. Rank by combined severity, Blocker/Critical first regardless of which lens found it.
3. Every finding needs: file/route, lens, severity, concrete failure scenario, fix. No vague "could be improved" entries.
4. State what was *not* covered (e.g. "did not test on mobile viewport," "no lens has payments in scope") — silent gaps read as complete coverage when they aren't.

## Output Format
A single report: findings table (ranked), then a one-line heuristic verdict per lens ("UI/UX: 2 Medium, task completable but Maria's application had no detail view — see finding #3"), then an overall go/no-go recommendation for shipping.

## See Also
- `dev-ui-ux-reviewer`, `dev-security-reviewer`, `dev-performance-reviewer`, `dev-code-quality-reviewer` — the four lenses
- `docs/agent-harness.md` — this repo's multi-agent implementation-harness pattern, which this review harness is designed to follow as its final phase
