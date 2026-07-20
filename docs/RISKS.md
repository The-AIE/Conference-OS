# Risk register

Known blind spots, risks, and usability gaps for ConferenceOS, each mapped to a tracking issue. Compiled 2026-07-18 from the QA report, the backlog, the live infra config, and observed dev-workflow behavior. Filter issues by the `risk` and `blocks-launch` labels.

Issue #88 isolated Preview and Development from Production. Schema changes still
reach Production through the guarded Vercel build, and issue #89 still blocks
direct Production migration deployment. Treat `blocks-launch` items as gates
for taking real registrations/payments.

## Blocks a real (money-taking) launch

| Risk | Issue |
|---|---|
| Prod migrations never reconciled; schema ships via `prisma db push` — no history, no rollback, can drop data | #89 |
| Legacy Production Neon resource still allows all environment connections; current project aliases are Production-only, but an Owner must lock the resource and rotate credentials | #229 |
| No tested backups/restore (Neon PITR + drill) | #90 |
| Stripe is a placeholder key + webhook secret unset — can't take real payments | #92 |
| Checkout compliance: clickwrap Terms of Sale, consent logging, FTC all-in pricing, Stripe Tax | #20 (existing) |

## Resolved controls

| Control | Issue |
|---|---|
| Preview and Development now use the separate `conference-os-nonprod` Neon resource; legacy Production aliases and all unsafe/unverified predecessor credentials are removed from both scopes, while Production's canonical database and data were not changed | #88 |

## High — data integrity, security, deliverability, reliability

| Risk | Issue |
|---|---|
| CI is red repo-wide (tmp CVE via @lhci/cli) → green CI is meaningless; real failures hide | #91 |
| `/admin` fail-closed unverified with current Clerk test keys | #93 |
| No rate limiting on public POST endpoints (spam + Twilio/Anthropic spend abuse) | #94 |
| Prod error tracking/alerting unset (Sentry) + no event-week on-call | #96 |
| Email deliverability (SPF/DKIM/DMARC + warm-up) — first big blast lands in spam | #97 |
| Ticket inventory integrity: `sold` counter, last-spot race, no PENDING cleanup → overselling | #98 |
| Day-of reliability unproven: no load test of the 9am spike; no status page | #100 |
| Register + CFP pages 404 on first load (cold-start) | #86, #87 (existing) |
| Input security incl. prompt injection across AI/MCP surfaces | #57 (existing) |

## Medium — compliance, product, technical debt

| Risk | Issue |
|---|---|
| Sensitive PII not encrypted at rest (dietary, tokens, contracts) | #95 |
| No custom domain / DNS plan (on .vercel.app) — SEO, deliverability, trust | #99 |
| MCP write-tools orphaned in `wip/mcp-rbac-stash` — admin plugin inert until landed | #102 |
| WCAG 2.1 AA manual/screen-reader pass not done | #103 |
| Attendee post-registration dead-end (no guided next steps) | #53 (existing) |
| No end-user docs / in-app help; `/api/docs` 404s | #44, #45 (existing) |

## Process — how the work is built

| Risk | Issue |
|---|---|
| Concurrency protocol adoption inconsistent — caused a schema clobber + cross-branch build break this week | #104 |
| Long-lived branches can stale `main`; controlled by the live weekday merge-cadence report, exact-head gates, WIP brake, and branch-cleanup runbook | #105 |
| Deprecated puce Vercel project + orphaned Neon DB still exist (git already disconnected) | #101 |

## The meta-risk

Most of these are *known* (they live in `BACKLOG.md` and the QA report). The gap
isn't awareness — it is maintaining an owned, prioritized register separating
"blocks launch" from "later." Environment isolation under #88 removed one
failure mode, while the guarded build and exact schema review remain the brake
on changes touching `prisma/schema.prisma` until #89 reconciles Production
migration history.
