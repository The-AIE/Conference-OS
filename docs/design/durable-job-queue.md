# Durable job queue for fan-out sends and heavy operations

| Field | Value |
|---|---|
| **Status** | Proposed (decision-ready) |
| **Date** | 2026-07-23 |
| **Issue** | #451 (risk; parent EPIC #70 / B29 scale bar) |
| **Deciders** | Mark Hinkle (owner) |
| **Related** | #422 (session reminders pattern), #68 / B27 (morning briefs), #100 (load test — do not duplicate), #74 / B33 (push fan-out depends on this runner) |
| **Scope** | Design only — no application code, schema, or dependency changes in this PR |

---

## 1. Problem

At ~10k attendees, fan-out email/SMS and large exports cannot safely run inside a single Vercel serverless invocation (typical timeouts 10–60s on Hobby/Pro; longer only with explicit configuration). The product already chose **Inngest** as the event/job bus (`docs/architecture-notes.md`, `docs/BACKLOG.md` S-5). Some workloads already use it correctly; the highest-scale paths (organizer broadcasts, bulk invites) still send **inline on the request path**.

Issue #451 acceptance criteria (paraphrased):

1. Durable runner is standard for broadcast fan-out (chunked + rate limits), session reminders / morning briefs, and heavy off-request work (CSV exports, report aggregations, bulk image/gallery generation).
2. Jobs are **idempotent and resumable** (safe retry; no double-send on partial failure).
3. Request path only **enqueues** work and returns status.
4. Observability: queued / running / failed / complete, visible to ops (and eventually organizers).
5. Document the pattern for future features.

Out of scope here: multi-channel reminder product UI (#67 / #422 product), load test (#100), list pagination / indexes (siblings under #70), status page (#10).

---

## 2. Current state (repo inventory, 2026-07-23)

### 2.1 What is already installed

From `package.json` **dependencies** (relevant to jobs / messaging):

| Package | Version | Role |
|---|---|---|
| `inngest` | `^4.13.0` | Durable functions, cron, retries, step tools |
| `resend` | `^6.10.0` | Transactional email (`src/lib/resend.ts`) |
| `@prisma/client` / `prisma` | `^6.19.3` | Neon Postgres |
| `stripe` | `^22.0.0` | Payments (webhook path is sync) |

**Not installed** (would be new dependencies if chosen): `bullmq`, `ioredis`, `pg-boss`, `graphile-worker`, `@trigger.dev/*`, `@upstash/qstash`, AWS SQS SDKs, etc.

Twilio is **not** an npm dependency — `src/lib/twilio.ts` uses REST `fetch` (by design; see AGENTS.md preference for REST over new deps).

### 2.2 Inngest surface (exists and is the intended bus)

| Path | Role |
|---|---|
| `src/inngest/client.ts` | Single client, `id` from `INNGEST_APP_ID` (default `"conference-os"`) |
| `src/app/api/inngest/route.ts` | `serve({ client, functions })` — GET/POST/PUT |
| `src/inngest/functions.ts` | Registry of all functions |
| `src/middleware.ts` | Public: `/api/inngest`, `/api/inngest/(.*)` |
| Env (feature-level) | `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`, `INNGEST_APP_ID` (`scripts/bootstrap.ts`) |

**Registered functions today:**

| Function id | File | Trigger | Notes |
|---|---|---|---|
| `app-health-heartbeat` | `src/inngest/functions.ts` | Cron hourly | Writes `DomainEvent` `app.health.heartbeat` |
| `session-signup-reminder` | `src/inngest/session-reminders.ts` | Event `session-signup/reminder.requested` | **Golden path:** `step.sleepUntil`, `cancelOn`, `idempotency: event.data.signupId`, `retries: 3`, Resend `idempotencyKey`, throw-to-retry |
| `morning-brief-cron` | `src/inngest/morning-brief.ts` | Cron hourly | Lists recipients, **fans out** chunked (`RECIPIENT_CHUNK = 50`) via `step.sendEvent` |
| `morning-brief-recipient-send` | `src/inngest/morning-brief.ts` | Event per recipient | `idempotency: event.data.idempotencyKey`, `retries: 3` |
| `beehiiv-attendance-cron` | `src/inngest/beehiiv-attendance.ts` | Cron `*/15 * * * *` | Batch attendance pull |
| `beehiiv-attendance-on-demand` | `src/inngest/beehiiv-attendance.ts` | Event `virtual-session/attendance.sync` | Single/batch sync |

Meetup sync uses two Vercel cron paths: `GET /api/meetup/sync` (`0 13 * * *`) and `GET /api/meetup/recordings-sync` (`15 13 * * *` in `vercel.json`). The removed `meetup-daily-sync` Inngest function must not be re-registered (#2004).

Enqueue helpers already exist:

- `src/lib/session-reminders-dispatch.ts` — `inngest.send` for schedule/cancel (fire-and-forget; never throws into signup path).
- Organizer virtual actions fire-and-forget Beehiiv attendance sync via `inngest.send` (`src/app/(admin)/organizer/events/[slug]/virtual/actions.ts`).

**Status integration:** `src/lib/status.ts` classifies jobs from last heartbeat `DomainEvent` when Inngest env is present (`docs/runbooks/uptime-status.md`).

### 2.3 What is *not* used for async app work

| Mechanism | Finding |
|---|---|
| Next.js `after()` | **No usages** under `src/` for deferred work |
| `waitUntil` | Only service-worker / Playwright (`public/sw.js`, e2e), not request lifecycle |
| Vercel Cron in `vercel.json` | `/api/meetup/sync` at `0 13 * * *` and `/api/meetup/recordings-sync` at `15 13 * * *` |
| `src/app/api/comms/ticklers/route.ts` | **Removed** — superseded by AssetDeadline + Inngest (schema-delta §L); was never wired as a real cron |
| Second job runner | None in tree |

### 2.4 Fan-out and bulk send paths **today**

#### A. Organizer broadcast (highest risk — still inline)

| | |
|---|---|
| **Entry** | `sendBroadcast` in `src/app/(admin)/organizer/events/[slug]/messaging/actions.ts` |
| **Audience** | `src/lib/broadcast-recipients.ts` + messaging action resolvers |
| **Persistence** | `Broadcast` + `BroadcastRecipient` (`prisma/schema.prisma`) |
| **Pattern** | Create `Broadcast` with unique `requestId` (client-supplied de-dupe) → `createMany` pending rows → **for-loop** over recipients in `CHUNK_SIZE = 20` → `Promise.all` email/SMS per chunk → mark each recipient → roll up `emailSent` / `smsSent` / `failedCount` / status `SENT` \| `PARTIAL` \| `FAILED` |
| **Providers** | `sendEmail` (`src/lib/resend.ts`), `sendSms` (`src/lib/twilio.ts`) |

**Partial good news:** request-level de-dupe via unique `requestId`; per-recipient status rows and composite unique `(broadcastId, registrationId, channel)`; index on `(broadcastId, status)` (#449).

**Scale failure modes:**

1. **Serverless timeout** — 10k recipients × (email and/or SMS) at 20 concurrent still means hundreds of sequential batches of network RTT; one invocation can die mid-send with status left `SENDING` and many `PENDING` recipients.
2. **No automatic retry / resume** — failed or PENDING recipients are not re-queued; organizer must re-send (risking double-send unless they carefully re-filter).
3. **No provider-level idempotency on broadcast email** — `sendEmail` supports `idempotencyKey` but broadcast path does not pass one (unlike invites / session reminders).
4. **No SMS idempotency** — Twilio path has no MessageSid claim / provider idempotency key.
5. **No concurrency / rate-limit policy** shared with Resend/Twilio quotas beyond fixed chunk 20.
6. **No dead-letter** — permanent failures only increment `failedCount` / recipient `error`; no ops surface for bulk redrive.
7. **Blocks the Server Action** — UI waits for the entire fan-out; poor UX and higher chance of client abort / double-submit (partially mitigated by `requestId`).

#### B. Invite-list bulk send (inline sequential)

| | |
|---|---|
| **Entry** | `sendInviteListAction` in `src/app/(admin)/organizer/events/[slug]/invites/actions.ts` |
| **Pattern** | Sequential `for` over candidates: issue claim token → `sendEmail` with `idempotencyKey: invitee-invite:${invitee.id}` |

**Failure modes:** entire list runs in one request; email failures are non-fatal (token already issued — `sent` vs `emailed` diverge); no resume of only failed emails; large CSV imports amplify timeout risk.

#### C. Golden-path fan-out already on Inngest (do not regress)

| Workload | Enqueue | Worker |
|---|---|---|
| Session agenda reminders (#422) | `src/lib/session-reminders-dispatch.ts` | `src/inngest/session-reminders.ts` |
| Morning brief (#68 / B27) | cron → `step.sendEvent` chunks | `src/inngest/morning-brief.ts` + `src/lib/morning-brief-dispatch.ts` |

These implement the target shape: **enqueue small events**, **per-recipient functions**, **idempotency keys**, **retries**, **optional cancel**, provider idempotency on Resend.

#### D. Other send paths (low fan-out today — keep sync unless volume grows)

| Path | File(s) | Notes |
|---|---|---|
| Test broadcast (1 email) | messaging `sendTestBroadcast` | Fine sync |
| CFP reviewer invite (1) | `.../cfp/reviewer-actions.ts` | Has Resend idempotency key |
| CFP status emails | `src/lib/cfp-comms.ts`, public CFP actions | One-off |
| Scholarship emails | `.../scholarships/actions.ts` | One-off |
| Registration verify email/SMS | `src/lib/registration-verify-server.ts` | One-off |
| Peer message notify | `src/lib/attendee-messages.ts` `deliverPeerNotification` | One recipient; not mass fan-out |
| Slack announcement after broadcast | messaging actions → Slack helper | Side effect after send |

#### E. Heavy / long work still on request path

| Workload | Path | Today |
|---|---|---|
| Report CSV export | `src/app/(admin)/organizer/events/[slug]/reports/export/route.ts` | Sync GET; capped at `REPORT_EXPORT_LIMIT = 5_000` rows (`src/lib/reports/types.ts`) |
| Report generate / email | `.../reports/actions.ts` | Server actions |
| Session recap AI draft | `src/lib/session-recap-generate.ts`, recap actions | Sync LLM call |
| Session image suggest | `src/app/api/admin/sessions/[sessionId]/suggest-images/route.ts` | Sync Anthropic |
| Invoice / prospectus PDF | invoice + prospectus routes | Sync render |
| GDPR data-request export | compliance data-requests UI | Client-triggered export |

These are **latency / timeout risks** at large event size, not yet mass-notification risks. Export already truncates; full-event async export is a later phase.

#### F. Dual-path admin/sync (not fan-out, but job-shaped)

| Path | Notes |
|---|---|
| `POST/GET /api/meetup/sync` and `POST/GET /api/meetup/recordings-sync` | Admin/manual entry points protected by their route contracts; daily scheduling is exclusively through the two `vercel.json` cron paths |
| DomainEvent model | Outbox shape exists (`dispatchedAt`); heartbeat writes rows; full generic outbox consumer not the primary broadcast path |

### 2.5 Where it breaks at scale (summary)

```
Organizer clicks "Send broadcast" to 10k attendees
  → Server Action loads all recipients into memory
  → Loops CHUNK_SIZE=20 until done OR function timeout
  → Partial BroadcastRecipient rows SENT, rest PENDING
  → No worker reclaims PENDING
  → Retry = new broadcast or manual mess
```

Contrast morning brief:

```
Cron → list recipients → step.sendEvent 50-at-a-time
  → N independent Inngest runs (idempotent per day×email)
  → Retries per recipient; one failure does not kill the blast
```

**The gap for #451 is not “install a queue.” It is “stop doing broadcast (and bulk invite) the first way; standardize on the second.”**

---

## 3. Requirements

| ID | Requirement | Acceptance signal |
|---|---|---|
| R1 | **Durability** | Enqueue is ACID w.r.t. intent (broadcast row or outbox event); work survives process death |
| R2 | **Retries + backoff** | Transient provider/DB failures re-attempted with backoff; max attempts then terminal |
| R3 | **Idempotency** | Same logical send cannot double-deliver on retry (app key + provider key where available) |
| R4 | **Concurrency limits** | Global and per-provider caps (e.g. Resend RPS, Twilio MPS); optional per-event caps |
| R5 | **Per-event isolation** | One event’s blast cannot starve or poison another’s jobs (concurrency keys / function isolation) |
| R6 | **Observability** | Job (and preferably per-recipient) status: queued / running / failed / complete; ops can find dead-letters |
| R7 | **Dead-letter / redrive** | Exhausted retries land in a queryable failed state; supported redrive path for ops |
| R8 | **Request path thin** | HTTP/Server Action creates intent + returns immediately with status handle |
| R9 | **Chunking** | Fan-out never loads “send all N” into one function body beyond bounded chunk size |
| R10 | **Fit stack** | Prefer existing Neon + Vercel + installed deps; minimize new vendors and schema risk |

Non-goals for the first cut: multi-tenant multi-deployment job isolation beyond `eventId` keys; full organizer “job console” UI (status on `Broadcast` may suffice initially); push notification product (#74) — only the shared runner pattern.

---

## 4. Options compared

### Option A — Stay on current mechanism (inline Server Actions + partial Broadcast ledger)

**What it is:** Keep `sendBroadcast` / invite loops as-is; maybe tweak `CHUNK_SIZE` or `maxDuration`.

| Criterion | Fit |
|---|---|
| R1 Durability | Weak — partial DB state only; no reclaim worker |
| R2 Retries | None automatic |
| R3 Idempotency | Partial (`requestId`); no per-message provider keys on broadcast |
| R4 Concurrency | Ad-hoc chunk only |
| R5 Isolation | Single invocation per blast; multi-blast races share process limits |
| R6 Observability | Broadcast counters only; no run history |
| R7 Dead-letter | No |
| R8 Thin request | Fail |
| Ops cost | Zero new cost |
| Dependencies | None |
| Migration | None |

**Verdict:** Unacceptable for 10k scale (this is the risk #451 labels). Fine for one-off transactional emails.

---

### Option B — Extend Inngest (already installed)

**What it is:** Make Inngest the **standard durable runner**. Port broadcast and bulk invite to the morning-brief / session-reminder pattern: enqueue → chunk fan-out → per-recipient (or small-batch) functions with idempotency + retries. Use Inngest concurrency keys, function retries, and dashboard for ops; keep `Broadcast` / `BroadcastRecipient` as the product ledger.

| Criterion | Fit |
|---|---|
| R1 | Strong — Inngest owns run state; DB holds business ledger |
| R2 | Built-in (`retries`, step memoization) |
| R3 | Function `idempotency` + Resend `idempotencyKey` (already proven on reminders/invites) |
| R4 | Inngest concurrency config + chunk sizes; align with provider limits |
| R5 | `concurrency: { key: "event.data.eventId", limit: N }` (or similar) |
| R6 | Inngest dashboard + existing Broadcast status; heartbeat already on status page |
| R7 | Failed runs visible in Inngest; map terminal failures to `BroadcastRecipient.status` + optional DomainEvent |
| R8 | Action creates Broadcast `SENDING` + `inngest.send` + returns |
| Ops cost | Inngest free tier historically sufficient for early product; scale later on paid tier. Env keys already documented. |
| Dependencies | **None new** — `inngest@^4.13.0` already in `package.json` |
| Vendor lock-in | Moderate (function DSL + cloud scheduler). Mitigated: business logic stays in `src/lib/*`; Inngest files are thin adapters (already the style). Architecture-notes already selected this over GHA/cron. |
| Migration | Low–medium: first PR for broadcast only; copy morning-brief structure; no second runner |

**Verdict:** **Recommended.** Aligns with issue text (“reuse Inngest … rather than inventing a second runner”), architecture-notes, and two production-shaped workloads already shipped.

---

### Option C — Postgres-backed queue in existing Neon DB

**What it is:** `Job` / `JobAttempt` tables + poller (Vercel Cron every minute, or long-running worker elsewhere). Patterns: SKIP LOCKED, `pg-boss`, or hand-rolled.

| Criterion | Fit |
|---|---|
| R1 | Strong if enqueue is same transaction as Broadcast create |
| R2–R7 | **Must hand-roll** retries, backoff, visibility timeout, DLQ, concurrency, cancellation, scheduled sleep |
| R8 | Achievable |
| Ops cost | No new vendor $; **burns Neon connections and CPU** for poll workers; competes with app traffic on event day |
| Dependencies | None if hand-rolled; **new** if `pg-boss` / Graphile Worker |
| Lock-in | Low vendor; high **own maintenance** |
| Migration | Medium–high: design schema, worker security (`CRON_SECRET`), local dev story, observability UI from scratch |
| Production note | Schema apply is serialized and guarded (`scripts/build.mjs`); new job tables are additive but still a production apply event |

**Verdict:** Viable fallback if Inngest were unavailable or policy forbade external job clouds. **Worse total cost** given Inngest is already wired and `step.sleepUntil` / cancel are painful to reimplement (reminders already need sleep).

---

### Option D — Hosted queue other than Inngest (Trigger.dev, QStash, SQS+Lambda, etc.)

| Criterion | Fit |
|---|---|
| Capabilities | Comparable to Inngest depending on product |
| Dependencies | **New** package(s) + credentials + serve routes |
| Lock-in | Replaces one vendor with another while **duplicate** of installed Inngest |
| Migration | High — rewrite existing 7 functions + dual-run period |
| Ops | Second dashboard, second failure mode |

**Verdict:** Reject while Inngest remains installed and functional. Only revisit if Inngest pricing/limits or reliability become a hard blocker (re-evaluate with data from #100 load tests).

---

### Comparison matrix (short)

| | A Inline | B Inngest | C Neon jobs | D Other host |
|---|---|---|---|---|
| Meets R1–R9 at 10k | No | Yes | Yes (with build) | Yes (with build) |
| New npm dependency | No | **No** | Maybe | Yes |
| New vendor | No | No (already) | No | Yes |
| Fits existing code | Status quo | **Yes** | Partial | No |
| Effort to first safe broadcast | N/A | **Small** | Large | Large |
| Matches prior ADRs / notes | No | **Yes** | Explicit fallback in architecture-notes | No |

---

## 5. Recommendation

### Adopt and extend Inngest as the durable job runner (Option B).

**Rationale:**

1. **Already paid the integration tax** — client, serve route, middleware allowlist, env bootstrap, status heartbeat, seven functions including two **fan-out** patterns.
2. **Issue #451 and architecture-notes already prescribe this** — this design confirms that remains correct after a 2026-07-23 code inventory.
3. **Zero new dependencies** vs inventing pg-boss/SQS or a second SaaS.
4. **Business ledger can stay in Prisma** (`Broadcast` / `BroadcastRecipient`) so organizers keep product-facing status without Inngest UI literacy.
5. **Clear anti-pattern rule** for agents and humans:

> If work can exceed one serverless invocation **or** touch thousands of rows / recipients, it goes through Inngest (enqueue from the request path; do the work in functions). One-off transactional messages (verify code, single invite) may stay sync.

**Reject for now:** Option A (insufficient), Option D (duplicate runner). **Hold Option C** as documented fallback if Inngest must be exited.

### First workload to move

**Organizer broadcast fan-out** (`sendBroadcast` in messaging actions).

Why first:

- Highest scale and highest user-visible failure mode (partial “everyone was notified” lies).
- Already has `Broadcast` / `BroadcastRecipient` ledger and `requestId` — map cleanly to enqueue + per-chunk / per-recipient workers.
- Morning brief is the template; session reminders prove Resend idempotency + throw-to-retry.
- Unblocks day-of comms reliability ahead of #100 load validation and later push fan-out (#74).

**Second:** bulk invite list send (`sendInviteListAction`).  
**Third (as needed):** async full CSV / heavy report materialization when 5k cap is insufficient; bulk AI/image jobs if product demands parallel generation.

---

## 6. Phased migration plan

### Phase 0 — Document and gate (this PR)

- [x] Inventory current paths (this doc).
- [ ] Decision recorded: **Inngest is the standard runner** (merge this design).
- [ ] No code in this phase.

### Phase 1 — Broadcast on Inngest (closes the critical #451 risk)

**Goal:** Request path never loops sends.

1. **Server Action changes** (`messaging/actions.ts`):
   - Validate, resolve audience, create `Broadcast` + `BroadcastRecipient` rows (`PENDING`) as today.
   - `await inngest.send({ name: 'broadcast/send.requested', data: { broadcastId, eventId, requestId } })`.
   - Return immediately with `broadcastId` + status `SENDING` (do not wait for delivery summary of all recipients).
2. **Functions** (new file e.g. `src/inngest/broadcast.ts`, register in `functions.ts`):
   - `broadcast-orchestrator`: load pending recipients in pages; `step.sendEvent` chunks (start **25–50** per event, tune with provider limits); set final status when no PENDING remain (or spawn a finalizer).
   - `broadcast-recipient-send` (or small-batch send): for each unit, call `sendEmail` / `sendSms` with  
     `idempotencyKey: broadcast:${broadcastId}:${registrationId|email}:${channel}`; update `BroadcastRecipient`; throw on transient failure for Inngest retry.
3. **Idempotency / resume:**
   - Skip recipients already `SENT` (or `SKIPPED`).
   - Orchestrator safe to re-run: only enqueues PENDING.
   - Keep unique `requestId` so double-click does not create a second blast.
4. **Concurrency:**
   - Function-level concurrency keyed by `eventId` and/or global cap for SMS vs email.
5. **Observability:**
   - Existing Broadcast rollups updated by workers (or periodic rollup step).
   - Structured logs with `broadcastId`, `eventId`, counts.
   - Inngest dashboard for failed runs; map permanent fail → recipient `FAILED` + `error`.
6. **Tests:** unit tests for pure chunking / status rollup; integration test that enqueue path does not call providers (mock `inngest.send`).
7. **DoD:** 1k+ recipient dry-run in nonprod without hitting action timeout; kill mid-run and show resume; no double email when retrying a SENT row.

**Schema:** Prefer **no schema change** first (statuses already exist). Only add columns if product needs `inngestRunId` or attempt counts (additive, named in active-work claim if so).

### Phase 2 — Bulk invites

- Same pattern: list action marks invitees + enqueues; worker sends with existing `invitee-invite:${id}` key.
- Separates “token issued” from “email delivered” cleanly for UI messaging.

### Phase 3 — Pattern library + remaining heavy work

- Short internal pattern note (can live as section 7 of this doc): “how to add a job.”
- Optional: async export job that writes to UploadThing / signed URL when exports must exceed `REPORT_EXPORT_LIMIT` or runtime budget.
- Optional: wrap long Anthropic jobs (recap, suggest-images) for timeout safety.
- Push fan-out (#74) implements **on this runner**, not a third system.

### Phase 4 — Hardening with #100

- Load-test broadcast path; tune chunk size, concurrency, and provider batching (Resend batch API if/when adopted — still behind Inngest).
- Confirm dead-letter redrive runbook (`docs/runbooks/` — implementation PR).

### Explicit non-migrations

- Do **not** reintroduce Vercel Cron ticklers (`api/comms/ticklers` stays stub until deleted with AssetDeadline Inngest work).
- Do **not** add BullMQ/Redis “because scale” without a written exit from Inngest.
- Do **not** put domain logic only inside Inngest handlers — keep `src/lib/*` callable from tests.

---

## 7. Implementation pattern (for future PRs)

```
Request / Server Action
  1. Authorize + validate
  2. Persist intent (Broadcast row, invitee rows, …) in Prisma
  3. inngest.send({ name, data })  // or rely on cron
  4. Return { id, status: 'queued' | 'SENDING' }

Inngest orchestrator (optional for large sets)
  step.run list/page PENDING
  step.sendEvent chunks of child events

Inngest unit-of-work function
  idempotency: stable key from data
  retries: 3–5
  concurrency: per eventId / global
  step.run:
    if already SENT → no-op
    send provider (Resend idempotencyKey when email)
    mark SENT | FAILED
  throw on transient failure
```

**Reference implementations to copy:**

- Fan-out cron: `src/inngest/morning-brief.ts`
- Sleep + cancel + idempotency: `src/inngest/session-reminders.ts`
- Enqueue helper style: `src/lib/session-reminders-dispatch.ts`

---

## 8. Risks and open questions

| Risk | Mitigation |
|---|---|
| Inngest credentials not set in an environment | Heartbeat / status already surfaces; fail closed on enqueue with clear organizer error |
| Double-send if worker marks SENT after provider accepted but before DB write | Provider idempotency key + mark PENDING→SENT carefully; prefer “claim” update with status condition |
| SMS lacks provider idempotency | Keep attempt ledger on `BroadcastRecipient`; consider Twilio Messaging Service + status callbacks later |
| Neon connection pressure from many concurrent steps | Cap concurrency; reuse Prisma singleton |
| Organizer UX expects sync summary | Return broadcast id + poll/revalidate messaging page; show live counts from `BroadcastRecipient` |
| Schema temptation | Stay additive-only; claim models in an open PR body if Phase 1 needs columns |

**Open questions for Mark (non-blocking for Phase 1 design):**

1. Prefer **per-recipient** Inngest events (max isolation, more function runs) vs **batches of N** (fewer runs, slightly harder partial retry)? Recommendation: **start with batches of ~20–25** matching today’s `CHUNK_SIZE`, with per-row status updates inside the batch (same as morning brief’s chunked enqueue + single-recipient send if volume cost is low).
2. Should terminal failures page organizers in-product, or is Inngest + messaging history enough for v1?

---

## 9. Decision

| Decision | Choice |
|---|---|
| Standard durable runner | **Inngest** (extend existing `src/inngest/*`) |
| First migration | **Organizer broadcast fan-out** |
| New dependencies | **None** |
| Neon job tables / second hosted queue | **Not now** (fallback documented) |
| Inline one-off email/SMS | **Allowed** for single-recipient transactional paths |

**One-sentence summary:** ConferenceOS already has the right job system installed; #451 is closed as a risk when broadcasts (then bulk invites) stop sending inside Server Actions and instead follow the morning-brief / session-reminder Inngest pattern with idempotent, chunked, observable delivery.

---

## Appendix A — Inventory checklist (grep-backed)

| Search | Result |
|---|---|
| `inngest` | Package + `src/inngest/*` + `/api/inngest` + docs/runbooks |
| `after(` | No Next.js request deferral usage |
| `waitUntil` | SW / e2e only |
| Cron under `src/app/api` | Ticklers route removed; Meetup event and recordings sync scheduled only by two `vercel.json` crons (Inngest `meetup-daily-sync` removed in #2004) |
| Email/SMS fan-out | Broadcast + invite bulk inline; morning brief / session reminders on Inngest |
| Queue packages in `package.json` | Only `inngest` |

## Appendix B — Key file index

```
src/inngest/client.ts
src/inngest/functions.ts
src/inngest/session-reminders.ts
src/inngest/morning-brief.ts
src/inngest/beehiiv-attendance.ts
src/app/api/inngest/route.ts
src/app/api/comms/ticklers/route.ts          # stub
src/app/api/meetup/sync/route.ts
src/lib/session-reminders-dispatch.ts
src/lib/morning-brief-dispatch.ts
src/lib/resend.ts
src/lib/twilio.ts
src/lib/broadcast-recipients.ts
src/app/(admin)/organizer/events/[slug]/messaging/actions.ts   # sendBroadcast
src/app/(admin)/organizer/events/[slug]/invites/actions.ts     # sendInviteListAction
src/app/(admin)/organizer/events/[slug]/reports/export/route.ts
docs/architecture-notes.md                   # prior Inngest decision
```
