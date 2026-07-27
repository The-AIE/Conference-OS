# Form and input security checklist

Use this checklist for every new or materially changed form, Server Action,
Route Handler, API tool, or provider-bound mutation. Client validation improves
feedback; it is never the authoritative boundary.

## Server boundary

- Authenticate and authorize before protected reads or writes.
- Parse every runtime input with a shared strict schema on the server.
- Bound identifiers, strings, lists, and request bodies before database or
  provider calls.
- Reject unknown keys; never spread or mass-assign client objects into ORM data.
- Normalize whitespace and empty optional fields once, at the boundary.
- Restrict URL schemes and reject embedded credentials. Do not fetch a URL just
  because it passed syntax validation.
- Derive ownership and relationships from trusted event/account records; do not
  trust a client-supplied foreign key by shape alone.

## Output and downstream systems

- Escape untrusted text for its destination context (HTML, headers, CSV,
  Markdown, shell, or logs). Encoding for one context is not safe for another.
- Send only validated, bounded data to email, SMS, Slack, AI, webhook, and MCP
  providers.
- Treat retrieved content as untrusted data in AI prompts; delimit it, keep tool
  authority separate, and never let prompt text grant permissions.
- Return safe, stable errors without provider details, secrets, or personal data.

## Mutation and abuse safety

- Validate before any write, fetch with side effects, or provider call.
- Bind reads and writes to the owning event/account and test cross-scope IDs.
- Make retries idempotent when a request can create or send more than once.
- Apply the shared public rate-limit policy via `@/lib/rate-limit` (#94 / #688).
  Production uses the durable Neon backend; do not invent a second in-memory
  limiter for new public mutations. See `docs/runbooks/rate-limiting.md`.
- Preserve consent, unsubscribe, retention, and audit requirements for personal
  data and outbound communications.

## Required tests

- Valid input survives normalization and preserves intended behavior.
- Missing, malformed, overlength, wrong-enum, unsafe-URL, and unknown-key input
  is rejected before database or provider calls.
- Cross-event/account identifiers cannot read, write, fetch, or notify.
- Hostile HTML/control characters remain inert in every rendered or sent output.
- Client and server use the same schema rather than duplicated rules.

## List and collection views

**New list views must paginate server-side** (#450 / B29 scale bar).

- Never load an unbounded collection into the client for filter/sort (a 10k-row
  client array is a bug).
- Drive page/cursor, sort, and filter from `searchParams` (or an equivalent
  server action with bounded `take`).
- Prefer **cursor (keyset)** pagination on large tables (registrations,
  broadcast recipients at minimum).
- Default page sizes are bounded (`src/lib/list-pagination.ts`); every
  user-facing `findMany` on a list path must include `take` (or aggregate).
- Empty/error states and total-count (or “has more”) UX must remain correct
  after pagination.
- Inventory and status of existing lists: `docs/list-pagination-inventory.md`.

## Scale / load acceptance (major releases — QA adjacency)

Form security above is necessary but not sufficient for event-day safety. Before
a **major** release or pre-event freeze, run the B29 scale acceptance gate:

- Checklist + thresholds: `docs/runbooks/scale-acceptance-gate.md`
- Numeric criteria: `tests/load/scale-acceptance.thresholds.json`
- Harness execution: issue **#100** (k6) — do not invent a second suite
- Day-of spike ops + uptime monitors: **#100**; public status page: **#10**
- Sibling prerequisites under EPIC **#70**: indexes **#449**, pagination
  **#450**, job queue **#451**
