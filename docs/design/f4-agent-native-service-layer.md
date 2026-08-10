# Design: F-4 Agent-Native Service Layer

**Status:** proposal — needs Mark's sign-off on the five scope decisions below before any implementation starts
**Date:** 2026-08-10
**Backlog:** `docs/BACKLOG.md` F-4 ("one service layer, Zod boundaries, optimistic locking, idempotency keys, audit log, domain-event outbox + Inngest")
**Related:** `docs/schema-delta.md` §G (outbox/webhook models), `docs/design/agent-quality-contract.md` (a *different*, already-decided initiative — see Non-goals)
**Owner decision needed:** yes — this doc is blocked on Mark choosing one option in each of §1–§5 before implementation is lane-ready.

## Why this doc exists

F-4 has been a P0 backlog row since 2026-07-17 with no design behind it.
Scoping it (2026-08-10) found four *different, independently-built* partial
patterns already in production, each solving one piece of F-4's stated goal
for one specific domain, none generalized. Before this becomes buildable
work, someone has to decide whether to generalize the existing patterns,
replace them, or leave them and scope F-4 down to only new code going
forward. That decision is this doc's job — implementation is not.

## What already exists (surveyed, not assumed)

| F-4 goal | Current state | Where |
|---|---|---|
| Domain-event outbox | `DomainEvent` + `WebhookSubscription` models exist, migrated 2026-07-17 (S-5). Written from 8 call sites (Inngest heartbeat, schedule-service, activity-write, support workflows, link-check, not-found-reporting). | `prisma/schema.prisma`, `src/inngest/*` |
| Audit log | `AuditLog` model exists, written from 18 files / 29 call sites. #498 (closed 2026-07-23) was a gap-fill pass on missing entries, not a systematic guarantee — a new mutation path still has to remember to call it. | `prisma/schema.prisma`, scattered `src/lib`/`src/app` call sites |
| Idempotency keys | Pattern exists twice, independently: `SlackDelivery` and `DiscordDelivery` each implement `@@unique([eventId, idempotencyKey])` with near-identical logic, copy-pasted per integration. | `prisma/schema.prisma` |
| Optimistic locking | Does not exist as version columns anywhere. `schedule-service.ts` combines two *distinct* mechanisms, not one: Postgres `SERIALIZABLE` isolation + single retry on `P2034` (handles transaction-level write conflicts the database itself detects) **plus** its own expected-state predicates that detect stale writes and record them via `AuditLog`/`DomainEvent` inside the same transaction (closer to actual compare-and-swap). The retry-on-`P2034` half alone is not optimistic locking — the stale-write-predicate half is what does that job today, and only for scheduling. | `src/lib/schedule-service.ts` |
| One service layer | Does not exist. `src/lib/services/` holds 4 narrow files (expenses, revenue-dashboard, sponsorship, venue-booth-layout) plus `schedule-service.ts`. Reproducible counts (2026-08-10, `rg` over `src/app`+`src/lib`): direct Prisma **write** calls (`create`/`createMany`/`update`/`updateMany`/`upsert`/`delete`/`deleteMany`) total **477 call sites across 118 files**; any direct `prisma.*` call (reads included) spans **348 files**. §1's scope decision is about the write-call count (477/118), since reads are explicitly out of scope (see Non-goals). | `src/lib/services/` vs. everywhere else |
| Zod boundaries | 16 files import Zod today — spot validation at a few entry points, not a systematic API/Server-Action boundary. | grep `from "zod"` |

**Not superseded by anything else in flight.** The 2026-07-26 agent-quality-harness decision (`docs/design/agent-quality-contract.md`) is about *how agent-written PRs get reviewed* (dispatch-return validation, cross-vendor gates) — its own entry says explicitly "No product schema." F-4 is the *application's* runtime architecture. Different problem, no overlap.

## Non-goals

- Rebuilding or touching the agent-review harness (`agent-quality-contract.md` is a separate, already-decided initiative).
- A big-bang rewrite. Whatever scope Mark picks below, land it as additive, reviewable, Tier-C-gated PRs — same discipline as every schema change in this repo.
- Solving F-4 for read paths. Every open question below is about *mutations* (writes, side effects, money, consent). Read-heavy pages calling Prisma directly are not in scope.

## The five decisions

### §1 — How much of the app does "one service layer" cover?

- **(a) Everything.** Retrofit all 477 direct-Prisma write call sites (118 files) to go through a service layer.
- **(b) New and high-risk paths only.** Require the service layer for new mutation code and for money/consent/auth-adjacent paths (which are Tier C already — never bulk-delegated, human-supervised regardless of this decision). Leave the rest of the 118 files as-is, grandfathered.

**Recommendation: (b).** A full retrofit is 3–6 weeks of pure migration work with no user-facing payoff and real regression risk in mature, working code (event marketing pages, reporting, etc.) that has no active reliability complaints. Scoping to new + high-risk paths is 1–2 weeks and puts the guarantee exactly where an ungated mutation would actually hurt (double-charges, consent violations, race conditions on money or SMS/email sends) — the same set of concerns already carved out as Tier C in the fleet's own delegation rules.

### §2 — Optimistic locking: version columns, or generalize `schedule-service.ts`'s pattern?

- **(a) Add `version Int` columns** to contended models (additive migration per model) and enforce compare-and-swap in the service layer.
- **(b) Generalize the existing `SERIALIZABLE` + single-retry pattern** already proven in `schedule-service.ts` into a shared helper, applied per-domain as each domain adopts the service layer.

**Recommendation: (b).** Version columns are a bigger, more invasive migration (a schema change per contended model, plus every existing write path must learn to check/bump it) for a guarantee close to what `schedule-service.ts` already delivers today with zero schema changes. Generalizing what's shipped is lower risk and faster to roll out per-domain — but "generalize" here means codifying BOTH halves of the existing pattern, not just the transaction isolation level: the shared helper must define, per Tier C mutation, (1) its expected-state predicate (what "stale" means for that model), (2) its transaction boundary (what else commits atomically with the compare-and-swap), and (3) idempotent-consumer rules for whatever `DomainEvent`/outbox row the transaction also writes. `SERIALIZABLE` + retry alone, without those three, is not the same guarantee as compare-and-swap.

### §3 — Idempotency keys: shared primitive, or keep per-integration?

- **(a) Extract a shared idempotency-key table/helper** (`@@unique([scope, idempotencyKey])` generalized from the `SlackDelivery`/`DiscordDelivery` shape) that any new mutation path can reuse.
- **(b) Leave Slack/Discord as they are**, and let each new integration keep re-implementing the same pattern.

**Recommendation: (a).** The pattern is already proven twice, and extracting it is the cheapest of the five decisions — but "extract a shared table" is not itself a complete contract, and this is exactly the kind of gap that hurts on a money or consent mutation if left implicit. The extraction must explicitly define: operation **scope** (what uniquely identifies "the same operation" — not just a caller-supplied key), **canonical request-payload binding** (a replayed key with *different* parameters must not be treated as a duplicate of a different mutation — reject or 409, don't silently return the first result), **atomic claim** (the unique-constraint insert itself is the lock, matching `SlackDelivery`/`DiscordDelivery`'s existing shape), **replay response** (what a legitimate retry gets back), **retryable vs. terminal failure states**, **stored result** (enough to answer a replay without re-executing side effects), and **retention** (when a claim row can be pruned). None of this is new work invented for this doc — it's making explicit what `SlackDelivery`/`DiscordDelivery` already do implicitly; the extraction just needs to keep doing all of it, not just the `@@unique` constraint.

### §4 — Audit log: enforce automatically, or keep manual call sites?

- **(a) Enforce via a Prisma Client Extension** that automatically writes an `AuditLog` row for mutations on a designated set of models/actions, so a new privileged mutation can't ship without an audit trail (closes the #498 gap class permanently).
- **(b) Keep the current manual-call-site pattern**, relying on code review (and periodic gap-fill passes like #498) to catch omissions.

**Recommendation: (a) for whatever set of models §1 puts in-scope, with real conditions attached — this is not a drop-in fix.** #498 already proved the manual pattern silently drifts (a real, shipped bug: privileged actions missing audit entries). But a Prisma Client Extension only observes **top-level** operations — it does not intercept nested writes performed as part of a single Prisma call via relations, so a mutation that nests a create/update inside another model's write would bypass the extension's audit hook entirely unless nested writes get their own explicit policy. Before this is buildable, the implementation must specify: context propagation (`actorType`/`actorId`/`action`/`entityType`/`entityId` are request-specific and often synthetic — the extension can't infer them, so the caller must supply them explicitly, likely via `AsyncLocalStorage` or an explicit parameter), the model/action mapping (which mutations get audited and how they map to the five required fields), a nested-write policy, recursion/bypass controls, failure behavior (does an audit-write failure roll back the mutation, or degrade separately?), and whether the extension writes `AuditLog` through the *same* transaction client as the mutation so both commit atomically. It must also either cover `src/lib/prisma-factory.ts`'s unextended client and any direct `PrismaClient` construction, or explicitly document that the guarantee applies only to callers using the extended client — otherwise "structurally impossible" overstates what actually ships.

### §5 — Rollout sequencing against a live, additive-only production schema

The shared idempotency-key table (§3) and the audit-logging Prisma extension (§4) are **prerequisites**, not parallel work — no domain can adopt the service layer under §2(b)'s compare-and-swap-plus-outbox pattern until both exist, since that pattern's own transaction writes an outbox row and (per §4) should write its audit row atomically. Land §3 and §4 first, fully specified per their conditions above, before the first domain migration.

Once those land: sequence per-domain (start with one Tier C domain — money or SMS/consent — as the pilot), not as one repo-wide cutover PR. Each domain's migration is its own reviewable, additive PR following the same discipline as any schema change in this repo (see the `cos-schema` skill's conventions at `plugins/conference-os-dev/skills/cos-schema/SKILL.md`, and `.github/workflows/schema-migration-guard.yml`'s migration-ordering gate — both pre-existing, not new for F-4). Define explicitly, before the pilot domain starts: migration order between §3/§4 and the pilot, mixed-version compatibility (old code paths coexisting with migrated ones mid-rollout), feature-flag behavior if the cutover needs a kill switch, and rollback/failure policy if a domain's migration needs to be reverted after partial rollout. No domain's cutover blocks another's once §3/§4 are live.

## Estimate (unchanged from the scoping pass, now decision-conditioned)

- **This doc → Mark's sign-off:** the four recommendations above are ready to implement as soon as confirmed or corrected.
- **Implementation, if (b)/(b)/(a)/(a) above are accepted as scoped:** roughly **1–2 weeks**, sequenced one Tier C domain at a time per §5, not delegable to the fleet at normal velocity since money/consent/auth paths stay human-supervised regardless of the service-layer wrapper around them.
- **If Mark instead wants the full retrofit (§1 = (a)):** 3–6 weeks, and the other four decisions' effort roughly doubles since every existing call site needs to be touched, not just new ones.

## Open question for Mark

Confirm or correct §1–§4's recommendations (or pick differently per-decision — they don't have to travel together). Once confirmed, this doc's status flips to "approved" and F-4 becomes lane-ready, scoped exactly to what's decided here.
