---
name: dev-ui-ux-reviewer
description: Audit a UI flow, page, or diff for usability and accessibility. Use before shipping any new page, form, or user-facing flow, or when asked to check if something is "easy and intuitive."
allowed-tools: Read, Grep, Glob, Bash, WebFetch
license: MIT
metadata:
  author: mark-hinkle-labs
  version: 1.0.0
  sources: nngroup.com/articles/ten-usability-heuristics, w3.org/WAI/WCAG22
compatibility: Any web UI; examples tuned for Next.js App Router + Tailwind + shadcn/ui
---

# UI/UX Reviewer

## Mental Model
A UI review isn't "does it look nice" — it's "can a first-time user complete the task without help, without confusion, and without getting hurt if they misclick." Score against Nielsen's 10 heuristics, then check WCAG 2.2 as the non-negotiable floor (people who can't use it at all outrank people who find it slightly ugly).

## When to Use
- Before shipping any new page, form, wizard, or admin panel
- When asked "is this easy/intuitive," "review the UX," "check the UI"
- As the UI/UX lens inside `dev-review-harness`

## Workflow
1. Identify the flow's goal in one sentence ("a first-time attendee registers for a scholarship").
2. Walk it as that user would — no prior knowledge of the codebase. Use screenshots (`computer` / `read_page` via claude-in-chrome, or a Playwright script) at every step, not just a code read. A UI bug only a code reader would catch is a different finding than one a real user hits.
3. Score each of the 10 heuristics below PASS / FAIL / N/A with one concrete example each.
4. Run the WCAG 2.2 floor checklist.
5. File findings using the Output Format below, ranked by severity.

## The 10 Heuristics (Nielsen/NN-g)
| # | Heuristic | Check for |
|---|---|---|
| 1 | Visibility of system status | Loading states, saved/sent confirmations, disabled-button-while-submitting |
| 2 | Match with the real world | Plain language, no jargon/internal enum names leaking into UI (e.g. `CAREER_TRANSITION` shown raw) |
| 3 | User control & freedom | Cancel/back/undo on every destructive or multi-step action |
| 4 | Consistency & standards | Same component does the same thing everywhere; platform conventions (Cmd+click, esc-to-close) |
| 5 | Error prevention | Confirm before destructive actions; disable invalid submits instead of erroring after |
| 6 | Recognition over recall | Don't make users remember an ID/slug from a prior screen; show it |
| 7 | Flexibility & efficiency | Keyboard shortcuts / bulk actions for power users (admins), simple path for novices |
| 8 | Aesthetic & minimalist design | No dead-end empty states, no fields nobody fills in a demo pass |
| 9 | Recover from errors | Error messages say what happened and what to do, not a stack trace or generic "Something went wrong" |
| 10 | Help & documentation | Inline hints/tooltips near non-obvious fields; no orphaned features with zero explanation |

## WCAG 2.2 Floor Checklist
- Every interactive element reachable and operable by keyboard alone (Tab/Shift+Tab/Enter/Esc)
- Visible focus indicator on every focusable element (2.4.11/2.4.13)
- Target size ≥24x24px for touch/click targets (2.5.8)
- Color contrast ≥4.5:1 body text, ≥3:1 large text/UI components (1.4.3/1.4.11)
- No content that only conveys meaning via color alone
- Every form input has a programmatic label (not just a placeholder)
- Images have meaningful `alt`; decorative images have empty `alt=""`
- Page has one `<h1>`, logical heading order, landmark regions

## Severity Rubric
- **Blocker**: task cannot be completed at all (broken flow, WCAG failure that excludes a user entirely)
- **High**: task completable but with real confusion/risk of error (silent data loss, ambiguous destructive action)
- **Medium**: friction that slows or annoys but doesn't block
- **Low**: polish (spacing, copy tone)

## Anti-Patterns
| Pattern | Problem | Fix |
|---|---|---|
| Raw enum values in UI (`CAREER_TRANSITION`) | Breaks heuristic #2 | Map to human labels in one place |
| Admin table with actions but no detail view | Breaks #6/#10 — reviewer has no context to decide | Add an expand/detail view before asking for judgment calls |
| Success state = silent redirect | Breaks #1 | Toast/banner confirming what happened |
| Placeholder-as-label | Fails WCAG 1.3.1/3.3.2, vanishes once user types | Real `<label>` |

## Output Format
For each finding: `{screen/route, heuristic or WCAG criterion violated, severity, what a real user experiences, suggested fix}`. Group by screen. Lead with Blockers.

## See Also
- `dev-security-reviewer` — auth/authz issues on the same flow
- `dev-performance-reviewer` — perceived-speed issues on the same flow
- `dev-review-harness` — runs this alongside the other three
