# Risk register

Known blind spots, risks, and usability gaps for ConferenceOS, each mapped to a tracking issue. Compiled 2026-07-18 from the QA report, the backlog, the live infra config, and observed dev-workflow behavior. Filter issues by the `risk` and `blocks-launch` labels.

**`blocks-launch` policy** (money-taking / real-registration gates only; review
membership when the launch milestone moves; do not use for process work):
`docs/runbooks/backlog-triage.md`.

Issue #88 isolated Preview and Development from Production. Schema changes reach
Production through the guarded Vercel build. Production's `_prisma_migrations`
was reconciled on 2026-07-22 (issue #89) via a verified `migrate resolve
--applied` walk, and the build cutover to `migrate deploy` — which gives real
history + rollback — **shipped**. The old push-based apply path is no longer
used. Issue #89 is closed;
`scripts/build.mjs` now applies committed migrations with `migrate deploy` and
`db push` must never be reintroduced. Treat `blocks-launch` items as gates for
taking real registrations/payments.

## Blocks a real (money-taking) launch

| Risk | Issue |
|---|---|
| Legacy Production Neon Marketplace resource (`neon-aquamarine-mountain`) still allows all environment connections; current project aliases are Production-only, but an Owner must lock the resource and rotate credentials — runbook `docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md` | #229 |
| No tested backups/restore (Neon PITR + drill) | #90 |
| Stripe is a placeholder key + webhook secret unset — can't take real payments | #92 |
| Checkout compliance: clickwrap Terms of Sale, consent logging, FTC all-in pricing, Stripe Tax | #20 (existing) |

## Resolved controls

| Control | Issue |
|---|---|
| Preview and Development now use the separate `the nonproduction resource named in the committed install map` Neon resource; legacy Production aliases and all unsafe/unverified predecessor credentials are removed from both scopes, while Production's canonical database and data were not changed | #88 |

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
| MCP write-tools are **live** (#102 closed). A key with a writing `mcpRole` can mutate event data and `set_cfp_status` emails speakers — key issuance is now a privileged action | #102 |
| WCAG 2.1 AA automated contracts + targeted fixes landed; **manual screen-reader pass still open** (see `docs/runbooks/wcag-screen-reader-checklist.md`) — not certification | #103 |
| Attendee post-registration dead-end (no guided next steps) | #53 (existing) |
| No end-user docs / in-app help; `/api/docs` 404s | #44, #45 (existing) |

## Process — how the work is built

| Risk | Issue |
|---|---|
| Concurrency protocol adoption inconsistent — caused a schema clobber + cross-branch build break this week | #104 |
| Long-lived branches can stale `main`; controlled by the live weekday merge-cadence report, exact-head gates, WIP brake, and branch-cleanup runbook | #105 |
| Deprecated duplicate Vercel project + orphaned Neon DB still exist (git already disconnected; project id is not stored here) | #101 |

## The meta-risk

Most of these are *known* (they live in `BACKLOG.md` and the QA report). The gap
isn't awareness — it is maintaining an owned, prioritized register separating
"blocks launch" from "later." Environment isolation under #88 removed one
failure mode, while the guarded build and exact schema review remain the brake
on changes touching `prisma/schema.prisma`. #89 reconciled Production migration
history on 2026-07-22 and its `migrate deploy` cutover has merged, so schema
changes now ship with real migration history and rollback; the previous
push-based apply path is no longer used.
