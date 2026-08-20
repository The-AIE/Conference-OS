# EventBrite integration — credentials, environment, and import runbook

Closes the documentation gap for the EventBrite bulk-import pipeline (epic
#1146: schema #1141, ticket-class mapping #1143, ephemeral Clerk users #1144,
loader #1142). This page documents the integration **as implemented** — where
the issue-tracker sketches and the shipped code differ, the code is
authoritative and this page follows the code.

Implementation lives in:

- `src/lib/eventbrite/` — REST client (`client.ts`), normalization
  (`normalize.ts`), dedupe (`dedupe.ts`), import planning/apply (`load.ts`),
  production-host guard (`guard.ts`), types (`types.ts`)
- `scripts/import-eventbrite-attendees.ts` — operator CLI
- `src/lib/ephemeral-clerk-user.ts` — Clerk create-or-link at import time
- `docs/runbooks/attendee-history-import.md` — ownership + auto-claim model
  for imported registrations (read it before running a live import)

## Credentials and environment

One token is required for live API access. `resolveEventbriteToken()`
(`src/lib/eventbrite/client.ts`) reads, in order:

| Env var | What it is |
| --- | --- |
| `EVENTBRITE_API_TOKEN` | Preferred. An EventBrite **private token** (Account Settings → Developer Links → API Keys) |
| `EVENTBRITE_OAUTH_TOKEN` | Fallback. An OAuth access token, if one is in hand |
| `EVENTBRITE_PRIVATE_TOKEN` | Fallback. Same value class as `EVENTBRITE_API_TOKEN`; accepted for compatibility |

All three carry the same bearer token shape; set exactly one, preferably
`EVENTBRITE_API_TOKEN`. The chain falls through only when a variable is
**unset**: `resolveEventbriteToken()` picks the first non-nullish value
before trimming, so an empty-string value (e.g. an exported but blank
`EVENTBRITE_API_TOKEN=`) short-circuits the chain and yields "no token"
instead of falling back to `EVENTBRITE_OAUTH_TOKEN` — unset the variable,
don't blank it. OAuth **client id/secret** pairs for a future
multi-tenant OAuth app are not consumed by any current code path — do not add
env vars for them until a consumer exists.

Handling rules (standard repo posture):

- Store values as Vercel environment secrets or in the operator's local
  shell for a one-off run; never in git, fixtures, or docs.
- The client never logs the token; keep it that way.
- The import is operator-run, one-shot tooling. There is no continuous
  sync, webhook, or server runtime dependency on these vars — an unset
  token only blocks the `--eventbrite-event` live-source path.

Other environment variables consumed by the CLI:

- `DATABASE_URL` — required for database-backed planning in **both** dry-run
  and live modes (dry-run reads existing registrations to compute skips).
- `CLERK_SECRET_KEY` — **required for live mode** (ephemeral Clerk
  provisioning) and **needed for an accurate dry-run Clerk plan**: dry-run
  reads Clerk (`getUserList`, read-only) to report `would-link` vs
  `would-create` per attendee. Without the key, dry-run still completes but
  reports every attendee as `clerk=would-create` — including emails that
  already have Clerk accounts — so don't trust the create/link split of a
  keyless dry-run.
- `IMPORT_FORCE=1` / `SEED_FORCE=1` — live-mode protected-host override,
  see Safety.

## What the client does (and API facts learned live)

`EventbriteClient` covers exactly three read surfaces: organization events
list, event attendees (paginated, `expand=answers`), and single-order fetch.

Facts confirmed against the live API on 2026-08-08 (running #1142's first
real import) — trust these over EventBrite's marketing numbers:

- **Attendee pagination is fixed at 50/page.** On the **attendees**
  endpoint, sending `page_size` returns `400 ARGUMENTS_ERROR` ("Unknown
  parameter"), so the client does not send it there. The organization
  **events-list** endpoint is different: it accepts `page_size`, and
  `listOrganizationEventsPage` deliberately sends `page_size=50`.
- **The real daily quota can be far below the documented 20k/day.** The
  observed `x-rate-limit` header showed a fully-exhausted `2000/2000`
  budget with `reset=1963s` (~33 minutes). Size import runs assuming a
  ~2,000-request budget until the account's own headers say otherwise.
- The client paces sequential page fetches (`pageDelayMs`, default 50ms ≈
  20 rps, no parallel fan-out) and retries a 429 at most
  `maxRateLimitRetries` (default 3) times. After that it throws
  `EventbriteRateLimitError`, which carries the parsed reset window —
  when the reset is tens of minutes out, **wait for it**; no in-process
  backoff can bridge it.

## Runbook: importing attendees

Full CLI reference: run the script with no args, or read the header of
`scripts/import-eventbrite-attendees.ts`. The shape:

```bash
# 1. Safe default — dry-run against a fixture (no EventBrite API calls, no
#    DB writes; it may still READ the database when DATABASE_URL is set)
npx tsx scripts/import-eventbrite-attendees.ts \
  --event all-things-ai-2025 \
  --fixture prisma/seed-data/eventbrite-attendees.fixture.json

# 2. Dry-run against live EventBrite (read-only API; still no DB writes)
EVENTBRITE_API_TOKEN=… npx tsx scripts/import-eventbrite-attendees.ts \
  --event all-things-ai-2025 \
  --eventbrite-event <ebEventId> \
  --dry-run

# 3. Live write (nonproduction; protected hosts refused without force)
EVENTBRITE_API_TOKEN=… npx tsx scripts/import-eventbrite-attendees.ts \
  --event all-things-ai-2025 \
  --eventbrite-event <ebEventId> \
  --live
```

Useful flags: `--fallback-ticket-type <id>` (when a `ticket_class_id` has no
`TicketType.eventbriteTicketClassId` match), `--include-cancelled`,
`--fetch-orders` (paid amounts from order details; live source only).

To find the EventBrite event id, list the organization's events with the
client (or the raw API): `GET /v3/organizations/{orgId}/events/` with the
bearer token; the org id is shown at eventbrite.com → Settings → Event
Organizers.

## Safety model (already enforced by the code)

- **Dry-run is the default.** Only `--live` writes, and dry-run never calls
  Clerk's write API.
- **Protected hosts are refused.** Live mode checks the target
  `DATABASE_URL` against the protected production host markers
  (`src/lib/eventbrite/guard.ts`) and refuses unless `IMPORT_FORCE=1` or
  `SEED_FORCE=1` is set deliberately. A Production import is an
  owner/operator decision executed as a claimed, logged task — never an
  agent's call.
- **Idempotent, with one known limit.** Re-runs skip by
  `Registration.eventbriteAttendeeId` (unique) and by (email, event), so a
  re-run never duplicates. Per-attendee writes are **not** wrapped in one
  transaction, though: a run interrupted between a registration insert and
  its answer/ticket side effects leaves that attendee partially imported,
  and a re-run skips (does not repair) the persisted registration. Making
  the per-attendee write atomic is tracked as a follow-up (#1446); until it
  lands, verify the printed summary and investigate any attendee whose run
  errored mid-write.
- **Attribution and audit.** Imported rows carry
  `registrationSource: EVENTBRITE`, `eventbriteOrderId`,
  `eventbriteBarcode`; the import prints a created/skipped/error summary.
  When an attendee has an EventBrite barcode, the writer sets the
  registration's `qrCode` to `eb:<barcode>` — a namespaced value that is
  neither the schema's CUID default nor the raw barcode; only rows
  without a barcode get the standard CUID `qrCode`. The raw barcode is
  kept in `eventbriteBarcode`. Note the `eb:` prefix means a physical
  EventBrite badge (which encodes the raw barcode) does not match
  `qrCode` verbatim at native check-in.
- **Ownership.** Each imported email is linked to an existing Clerk user or
  given an ephemeral account (`importedFrom: 'eventbrite'` metadata); when
  the real person later signs in with a matching verified email, their
  history auto-claims. Details and edge cases (typo'd emails, no
  admin-merge tool yet): `docs/runbooks/attendee-history-import.md`.

## Scope boundaries

- One-shot historical import only — no real-time sync, no webhooks, no
  OAuth tenant app today.
- Bulk **TicketType** creation from EventBrite ticket classes is
  deliberately out of scope of the loader (its documented Phase 4); the
  mapping field `TicketType.eventbriteTicketClassId` exists and misses are
  handled via `--fallback-ticket-type`.
- Ticket sales for current events use Ticket Tailor, not EventBrite — this
  integration exists to recover attendee history, not to sell tickets.
