# ConferenceOS

**The first AI-native, agent-run conference operating system.**

ConferenceOS is built from the ground up to help event teams move faster,
make better decisions, and deliver better event experiences. A single
deployment gives one organization a shared system for running multiple events,
from CFP and scheduling through ticketing, check-in, communications,
sponsorships, reporting, and the public event experience.

## Why AI-native

ConferenceOS treats agents as operators, not a chatbot added after the fact.
Its event data, role-scoped access, API surface, and audit trail are designed so
an authorized agent can understand an event, answer operational questions, and
increasingly carry out approved work in plain language.

The agent operations surface is still expanding. Current MCP tools provide
event-scoped reads for event details, schedules, speakers, registrations,
venues, FAQs, and sponsors. Write-capable operations remain in development and
must not be represented as complete; see
[`docs/user/using-agents.md`](./docs/user/using-agents.md) for current status.

## Product model

- **One organization, multiple events.** Events share one deployment and
  operating environment while keeping event data and public routes scoped by
  event.
- **One deployable package.** ConferenceOS is designed for Vercel with Neon
  Postgres, while optional integrations remain environment-gated.
- **One operating system for the event lifecycle.** Organizers manage program,
  attendees, sponsors, communications, onsite operations, and reporting in one
  system.
- **Agent-ready by design.** Role-limited access and audit logging provide the
  foundation for safe, reviewable agent operations.

The canonical product language and claim guardrails live in
[`docs/PRODUCT-POSITIONING.md`](./docs/PRODUCT-POSITIONING.md).

For task-oriented setup and operation, start with the illustrated
[`ConferenceOS user handbook`](./docs/user/README.md), then choose the guide for
organizers, attendees, speakers, reviewers, sponsors, staff, volunteers,
promoters, agent operators, or self-hosters.

## Stack

ConferenceOS uses Next.js App Router and React 19, Prisma 7 with Neon Postgres,
Tailwind CSS 4, Clerk, Stripe, Resend, Anthropic, UploadThing, and Inngest.

The supported bootstrap requires `DATABASE_URL` and `NEXT_PUBLIC_APP_URL`.
Protected pages also require Clerk, while other provider integrations are
optional and must degrade gracefully when they are not configured.

## Local development

```bash
npm install
npm run dev
```

Open [http://localhost:3111](http://localhost:3111). Before committing a
change, run the repository green gate:

```bash
npx prisma generate
npm run typecheck:ci
npm run build
```

**[`docs/README.md`](./docs/README.md) is the documentation index and the
tiebreaker when two documents disagree.** Read it first — it carries the
precedence rule (executable code beats prose) and a table of settled facts.

Then read [`AGENTS.md`](./AGENTS.md) before making changes. The
concurrent-worktree protocol is documented in
[`docs/concurrent-agents.md`](./docs/concurrent-agents.md); current review and
merge authority is
[`docs/handoff-claude-merge-2026-07-26.md`](./docs/handoff-claude-merge-2026-07-26.md);
canonical production facts live in
[`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md).

## Product maturity

The canonical Vercel deployment is a working demonstration, not a real-money
production environment. Clerk currently uses test credentials, Stripe is not
live, and the agent write surface is incomplete. See
[`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) for the current environment status.

## Ownership and license

Copyright (c) 2026 Mark R. Hinkle. ConferenceOS is open source software
licensed under the [GNU Affero General Public License v3.0 or later](./LICENSE)
(`AGPL-3.0-or-later`).

In plain terms: you can run, study, modify, and redistribute ConferenceOS. If
you modify it and let people use your modified version over a network (for
example, hosting it for your own conference), you must offer those users the
source code of your modified version under the same license (AGPL section 13).
Set `NEXT_PUBLIC_SOURCE_CODE_URL` to your repository at build time and the
public footer's "Source code" link will point there.

Contributions are accepted under the Developer Certificate of Origin; see
[`CONTRIBUTING.md`](./CONTRIBUTING.md). The ConferenceOS and All Things AI names
and logos are not licensed under the AGPL; see [`TRADEMARKS.md`](./TRADEMARKS.md).
Third-party material bundled in this repository is listed with its license in
[`NOTICE`](./NOTICE). Operator terms shown at first-run setup live in
[`docs/EULA.md`](./docs/EULA.md).
