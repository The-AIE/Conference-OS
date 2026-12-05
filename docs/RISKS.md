# Risk register

Known risks for anyone running or changing ConferenceOS, what controls exist
in the code, and what is still the operator's job. Reviewed 2026-11-12 against
the code in this tree. When this file and the code disagree, the code wins (see
[`README.md`](./README.md)).

An earlier version of this register tracked one deployment's launch blockers in
the pre-publication tracker. Those items were closed before publication, and
their issue numbers do not refer to this repository's tracker
([Issue numbers in this tree](./README.md#issue-numbers-in-this-tree)).

## Operator responsibilities

The code ships the guards below, but each one depends on configuration or a
drill that only the person running a deployment can do.

| Risk | What the code does | What you must do | Read |
|---|---|---|---|
| Data loss | Nothing on its own. The database is yours. | Turn on point-in-time recovery with your Postgres provider and rehearse a restore before you take real registrations. | [`runbooks/neon-pitr-restore.md`](./runbooks/neon-pitr-restore.md) |
| Taking money | Stripe is off until `STRIPE_SECRET_KEY` is set (`src/lib/stripe.ts`). The webhook verifies signatures (`src/app/api/webhooks/stripe/route.ts`). | Set live keys and the webhook secret, then run the live cutover checklist, including checkout terms and tax settings for your jurisdiction. | [`runbooks/stripe-live-cutover.md`](./runbooks/stripe-live-cutover.md), [`runbooks/stripe-payments.md`](./runbooks/stripe-payments.md) |
| Email landing in spam | Sends go through Resend when configured. | Set up SPF, DKIM, and DMARC on your sending domain and warm it up before a large send. | [`runbooks/email-deliverability.md`](./runbooks/email-deliverability.md), [`runbooks/domain-and-email.md`](./runbooks/domain-and-email.md) |
| Silent production errors | Sentry hooks are present and env-gated (`sentry.*.config.ts`, `instrumentation.ts`). | Set the Sentry variables and route alerts to someone who will see them during event week. | [`runbooks/error-tracking.md`](./runbooks/error-tracking.md), [`runbooks/uptime-status.md`](./runbooks/uptime-status.md) |
| Spam and spend abuse on public forms | A shared limiter covers public API mutations and spend-bearing routes (AI, email, SMS). Production uses the durable database backend and refuses the in-memory one unless a break-glass variable is set (`src/lib/rate-limit.ts`). Not every public server action uses it: session sign-up on the schedule page relies on bot checks only (#35). | Leave the production backend on `db`. Review limits before a large launch. | [`runbooks/rate-limiting.md`](./runbooks/rate-limiting.md) |
| Secrets and sensitive fields at rest | Integration secrets and selected fields (integration tokens, sponsor contract URLs, lead-capture contacts, sensitive registration answers) are encrypted with `SECRETS_ENCRYPTION_KEY` (`src/lib/secrets-encryption.ts`, `src/lib/field-encryption.ts`). Core attendee names and emails are not encrypted at rest. | Generate a strong key, store it outside the repository, and plan for rotation. Losing it makes encrypted fields unreadable. | [`runbooks/field-encryption.md`](./runbooks/field-encryption.md) |
| Organizer access | Protected routes fail closed to `/setup-required` until Clerk is configured. | Use Clerk production keys in production and review who holds organizer and admin roles. | [`../GETTING_STARTED.md`](../GETTING_STARTED.md), [`user/self-hosting.md`](./user/self-hosting.md#authentication-and-roles) |
| Agents changing event data | MCP write tools are live. A key's `mcpRole` bounds what it can do, and some writes (for example CFP status) email people. | Treat MCP key issuance as a privileged action. Issue the narrowest role that does the job and revoke keys you no longer use. | [`MCP-RBAC.md`](./MCP-RBAC.md), [`runbooks/mcp-monitoring.md`](./runbooks/mcp-monitoring.md) |
| Destructive scripts against production | The seed and other destructive scripts refuse protected production database hosts. | Register your production database host as protected before anyone runs a seed or reset against your environment. Never point a local `.env` at production. | [`user/self-hosting.md`](./user/self-hosting.md#database-and-schema-safety) |
| Event-morning traffic spike | A k6 scenario and thresholds ship in `tests/load/`. | Run the load test against a non-production copy sized like your event. | [`runbooks/load-test.md`](./runbooks/load-test.md) |
| Losing connectivity at check-in | Offline check-in is supported. | Rehearse the offline flow on the devices you will use at the door. | [`runbooks/offline-check-in.md`](./runbooks/offline-check-in.md) |
| Recovering without the original operator | Nothing on its own. | Keep a break-glass path: a second admin on each provider and an encrypted export of what you need to recover. | [`runbooks/break-glass.md`](./runbooks/break-glass.md) |

## Known gaps in the project

| Gap | Status |
|---|---|
| Accessibility | Automated WCAG 2.1 AA contracts and targeted fixes are in place. A manual screen-reader pass has not been completed, so this is not a conformance claim. See [`runbooks/wcag-screen-reader-checklist.md`](./runbooks/wcag-screen-reader-checklist.md). |
| MCP coverage | Partial. Check-in, ticketing, broadcast send, report exports, and most sponsor changes are not on MCP yet. A key's `tools/list` response is the authoritative list. See [`user/using-agents.md`](./user/using-agents.md). |
| Prompt injection | Public and attendee text bound for a model gets control characters stripped, a length limit, and the injection check from `src/lib/input-security.ts` on these paths: support chat messages and their replayed history (over-length history turns are withheld), admin image suggestions (including session tags, #38), pull-quote transcripts, promotions briefs, and session recap reviews and transcripts (#43; review comments are length-capped when they are submitted). Organizer- and speaker-authored event content (event and session descriptions, FAQs, ad copy) goes in as reference data, and the support agent's `agentContext` goes in as trusted organizer instructions; neither has an injection check. The check is a pattern heuristic: it reduces the risk; it does not remove it. Review agent and AI features with that in mind. |
| Upgrades for self-hosters | Schema changes are additive-only and replayed with `prisma migrate deploy`, but there is no packaged release channel yet. Read [`user/self-hosting.md`](./user/self-hosting.md#upgrade-discipline) before pulling a new version into production. |

## How changes are protected

- **Schema.** Additive-only changes, committed migrations, and a build guard
  that refuses non-additive drift (`scripts/build.mjs`,
  `scripts/schema-diff-guard.mjs`). Deployments apply committed migrations
  with `prisma migrate deploy`; never reintroduce a push-based apply path.
- **Required checks.** `quality`, `build-e2e-required`, `DCO`, and
  `review-evidence` must pass on the exact head before a merge.
- **Secrets.** A gitleaks scan of the full history runs in
  `.github/workflows/security-gate.yml`.
- **Fork pull requests.** Workflows that hold secrets refuse fork heads or never
  execute fork code, and the routine merge bot never merges a fork's pull
  request unattended (`scripts/merge-on-green.test.mjs`).

## Reporting a security problem

Report vulnerabilities privately as described in
[`../SECURITY.md`](../SECURITY.md), not in a public issue.
