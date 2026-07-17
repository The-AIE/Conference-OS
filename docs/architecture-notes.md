# Conference OS — Architecture Notes (Phase 0 Recon)

Date: 2026-07-17. Recon run against the working tree at `~/conference-os` on Mark's machine (git `main` @ 92815e1 + substantial uncommitted work).

## Actual stack

| Layer | Reality |
|---|---|
| Framework | Next.js **16.2.2** (App Router, RSC; AGENTS.md warns APIs differ from older Next — read `node_modules/next/dist/docs/` before coding) |
| UI | React 19.2.4, Tailwind CSS 4, lucide-react, sonner. **No shadcn/ui installed** despite imports in newer files |
| ORM/DB | Prisma 6.19.3 → **Neon Postgres** (pooled, us-east-1). `DATABASE_URL` in `.env` points at what looks like the live DB. **No `prisma/migrations/` dir** — schema managed via `db push` (no versioned migrations yet) |
| Auth | Clerk 7 (roles via `publicMetadata.role`), with a **demo-mode bypass** (see Security) |
| Payments | Stripe 22 (checkout, webhooks w/ signature verification) |
| Email | Resend + ESP sync layer (`src/lib/esp/`) with Beehiiv / Kit / Mailchimp providers |
| Uploads | UploadThing |
| AI | `@anthropic-ai/sdk` — support-agent chat (`src/app/api/support/chat`), `src/lib/agent.ts` |
| Agent connectivity | MCP server endpoint (`src/app/api/mcp`, `src/lib/mcp-server.ts`, `.well-known/mcp.json`) — read-only tools, bearer-token auth. *Currently untracked + broken (references missing models)* |
| API | REST `api/v1/*` with scoped API keys (SHA-256 hashed, prefix lookup), field allowlists |
| Deploy | Vercel (`.vercel/` present). **No `vercel.json`** → the cron-style endpoints (`api/comms/ticklers`) are not actually scheduled |
| Env | `.env` has only `DATABASE_URL`. No Clerk, Stripe, Resend, Twilio, or CRON_SECRET set locally → app runs in demo/bypass mode locally |

## Build health: RED

`npx tsc --noEmit` → **118 errors**. The repo has 8 commits; a large batch of newer files is **untracked** and references things that don't exist:

- Phantom Prisma models: `sessionReview`, `auditLog`, `eventTheme` / `theme` relation, `speakerDeadline`, `Event.githubRepo/githubToken`
- Phantom components: `@/components/ui/{card,button,badge,input,label,select,table}` (shadcn never installed)
- Affected files (all untracked): admin theme editor, admin reviews, admin backups, admin docs, admin auth-settings, `api/comms/ticklers`, `api/v1/.../reviews`, `api/admin/reviews`, `api/admin/backup`, `api/mcp` + `lib/mcp-server.ts`, `api/events/[eventSlug]/notify`, plus small errors in `sitemap.ts`, `not-found.tsx`, `setup/page.tsx`, `lib/utils.ts`, `SpeakerCard.tsx`, `AuthProviders.tsx`

**FEATURES.md and DOCUMENTATION.md describe the intended product, not the current one.** Volunteers, networking directory, themes, audit trail, session reviews, coming-soon mode: none have schema backing today.

Decision needed per feature: (a) finish it (add the missing models + install shadcn), or (b) quarantine it (delete/park the untracked files) and rebuild inside the SMS-suite phases. Recommendation: finish `sessionReview` (Phase 5 needs it), `auditLog` (Phase 7 needs it), and the MCP server (agent-native pillar); park themes/backups/auth-settings until after ship gate.

## Security posture (pre-hardening)

- **CRITICAL — demo auth bypass**: `src/lib/auth.ts` and `src/middleware.ts` skip Clerk entirely when keys are missing or contain "placeholder"; `requireAuth`/`requireRole`/`requireAdmin` all return a synthetic admin. If a deployment ever ships without real Clerk keys, the whole admin panel is public. Must become fail-closed: no keys → no admin, period.
- `.env` contains a live Neon connection string and is (correctly) gitignored, but the same DB serves local dev. Split dev/prod databases before agents start running `db push`.
- Good existing practice: hashed API keys, timing-safe CRON secret comparison, Stripe signature verification, field allowlists, MCP rate limiting (60 req/min).
- Nothing SMS/Twilio exists yet — no phone fields, no consent records, `CommChannel` enum = `EMAIL` only.

## What exists that the SMS suite can build on

- `SpeakerComm` + `CommStatus` — an outbound comms log pattern to extend (add SMS channel or a parallel `SmsMessage` model; schema-delta doc says which)
- `Registration` (attendees, per event, Clerk-linked) and `CfpSubmission`→`Session` (speakers) — the two audiences
- `Session` w/ `startTime`/`endTime`/`room` — reminders and T+10 rating prompts hang off this
- Seeder (`prisma/seed.ts`, 606 lines) — extend for SMS fixtures rather than writing from scratch
- Venue/Room models — venue maps attach here (`Venue.floorPlanUrl` exists but is a single URL; needs `VenueMap[]`)
- ESP sync + Resend — email side of double opt-in confirmations

## Agent-native architecture (Mark's requirement)

Goal: the same mutation is safe from web UI, REST API, or an agent (MCP), without breaking the app.

1. **One service layer, three doors.** Move all writes into `src/lib/services/*` functions validated with Zod. Web server actions, `api/v1` routes, and MCP write-tools all call the same service. No route-level `prisma.*.update` anywhere.
2. **Validation at the boundary, invariants in the service.** Zod schemas shared between form (react-hook-form resolvers already in the stack), REST, and MCP tool input schemas.
3. **Audit everything.** `AuditLog` records actor type (`human | api_key | agent`), actor id, action, entity, before/after diff. Admin UI shows it; agents get blamed like people.
4. **Concurrency safety.** `updatedAt`-based optimistic locking on agent/API writes so a stale agent can't clobber a newer human edit (409 on mismatch).
5. **Idempotency keys** on mutating API/MCP calls (agents retry; sends must not double).
6. **Domain events** (below) so every door emits the same signals.

## Event-driven design — and why GitHub Actions is the wrong tool

GitHub Actions is CI/CD: it reacts to repo pushes, not to a user editing their schedule. Keep GHA for CI (typecheck, tests, `npm audit`, ZAP baseline) only.

For app events ("attendee updated schedule → alert them now"), use a **transactional outbox + Inngest**:

- Services write a `DomainEvent` row (`schedule.item_added`, `profile.updated`, `session.time_changed`, `sms.inbound_received`, …) in the *same DB transaction* as the mutation — an event is never lost or emitted for a rolled-back write.
- **Inngest** (Vercel-native, free tier generous) consumes events and runs functions with retries, concurrency caps, and — key for us — `step.sleepUntil()` for scheduled work: T-15 talk reminders, T+10 rating prompts, post-conference testimonial asks. This replaces the "cron every minute" hack and gives per-event cancellation (attendee removes talk → cancel that reminder run).
- Immediate alerts: `session.time_changed` → fan out SMS to everyone who saved that talk, within seconds, with retries and no double-sends (Inngest dedupe on event id).
- Same bus powers outbound **webhook subscriptions** later, so external agents can react to conference events too.
- Fallback if we want zero new vendors: Vercel Cron (min every minute on Pro) + a `jobs` table. Works, but we hand-roll retries, locking, and cancellation that Inngest gives free. Not recommended given the schedule.

## Twilio integration points (unchanged from handoff, mapped to this stack)

- `src/lib/sms/` — send service (rate-limited, retry on 5xx, refuses unsubscribed numbers)
- `src/app/api/webhooks/twilio/` — inbound + status callbacks, signature-validated, replay-windowed (mirrors existing Stripe webhook pattern)
- Router state machine keyed on `SmsContact.awaitingContext` — Tier C code, exhaustive tests
- Env: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` (+ `INNGEST_*` keys)

## Long pole / external blockers

1. **A2P 10DLC registration** — US SMS to local numbers won't deliver reliably without it; brand + campaign approval takes days to weeks. Start immediately if not done.
2. Clerk production keys (currently absent locally).
3. Dev/prod database split on Neon (branching makes this trivial).

## Phase 0 exit criteria (revised)

1. `tsc --noEmit` clean; `next build` passes
2. Untracked work triaged: finish (reviews, audit log, MCP) or park (themes, backups, auth-settings)
3. Demo-auth bypass removed / fail-closed
4. Prisma migrations baseline created (`migrate dev` from current schema) against a **dev** Neon branch
5. Seeder extended per schema-delta and runs idempotently
6. Inngest wired with one hello-world event function deployed
