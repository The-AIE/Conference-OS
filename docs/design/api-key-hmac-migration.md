# API-key HMAC lookup migration — 414-D1

**Status: design for review; implementation HOLD.** Refs [#414](https://github.com/The-AIE/Conference-OS/issues/414).
Evidence captured 2026-12-10 against fetched `origin/main`
`a1fb22a08bbb4409b52ac92833b4bb808bb7096a`. All numbered source references below
are pinned to that revision. Initial discovery used
`2ea266474866fdbbd23bb9a67a7b8c421f7c8e67`; main advanced during gates, so the lane
fast-forwarded and the cited authentication sources were checked for changes (none). Observations describe code, not deployed configuration.
No secret value, environment file, production data, or hosted service was inspected.

## Decisions required before implementation

| Decision | Recommendation (not approval) | Required owner decision / release gate |
|---|---|---|
| D1: storage | Retain bcrypt; add an independently indexed HMAC representation with an explicit secret id | Schema owner selects columns versus related lookup records, constraints, and additive migration review. No schema is selected here. |
| D2: secret source | Purpose-specific server material with immutable ids and a bounded verification ring; do not reuse provider/encryption/erasure secrets | Owner identifies the configuration source, responsible custodian, entropy/encoding validation, isolation, provisioning, and rotation/retention policy. No new variable name or value is proposed. |
| D3: rotation | One writing id plus one previous verifying id initially; retain older material until covered keys migrate, expire, or are deliberately revoked | Owner approves ring bound, exact retirement window, treatment of nonexpiring keys, emergency revocation and restoration procedure. |
| D4: rollback | Keep bcrypt for every issued key throughout the compatibility phase, including new keys | Owner approves legacy-only acceptance cutoff and issuance rule, compatibility duration, and minimum rollback build. Unlimited legacy acceptance leaves the DB-writer bypass open; HMAC-only issuance is a later explicit gate. |
| D5: usage metadata | Best-effort post-response write, with a database-enforced rolling 60-second throttle | Owner must accept or reject crash-loss, unbounded staleness, and actively used connectors being marked unused and exposed to organizer revocation. The optional monotonic coalescing rule below is part of this held proposal, not an approved timestamp policy. |
| D6: rollout | Separate reviewed schema, secret provisioning, and implementation work after design approval | Tier C domain review, red-first tests, local integration evidence and owner release authorization; D1 does not authorize them. |

These questions block implementation of issue acceptance items 1–2, **not completion
of this discovery packet**. No runtime auth, key storage, schema, migration, workflow,
dependency, environment, deployment, or repository setting changes belong in D1.
The separate **414-U4 custom-domain/embed self-fetch unit is explicitly excluded**.

## Observed current path

| Step | Observed behavior and exact evidence |
|---|---|
| Ordinary issuance | `mintApiKey` validates name, role/event association and supported scopes, calculates optional expiry, then makes `cos_` + 24 random bytes as 48 lowercase hex characters. bcrypt cost 10; prefix is token characters 0–11. It creates the row, awaits an audit write, and returns plaintext once. Audit failure propagates after the row exists. [S01](#s01) |
| Other issuers | OAuth connector issuance independently uses the same random token, bcrypt cost and prefix. It sets connector name, creator, event_admin role, null event, deliberate OAuth scopes and configured TTL; catches errors and returns an error result. The maintenance CLI also directly creates bcrypt keys and catches audit failure. Both must participate in a later transition. [S02](#s02), [S03](#s03) |
| Storage | `ApiKey` has cuid `id`, optional event relation, name, unique `keyHash`, **nonunique, unindexed** `keyPrefix`, scopes, nullable MCP role, nullable last-use/expiry, active default true, creator and creation time. No hash algorithm or secret id is stored. The id is stable but is **not encoded in the bearer token**. The prefix contains only 8 random hex characters (32 bits), so collisions are valid. [S04](#s04) |
| Parsing / candidates | Exact `Bearer ` header, then exact `^cos_[0-9a-f]{48}$` grammar without trimming. Query all rows with equal 12-character prefix, active true and expiry null or strictly greater than the captured request time. No table-wide bcrypt scan; the prefix query itself has no declared index. No ordering or limit is specified. [S05](#s05) |
| Verification / scopes | Sequential `bcrypt.compare` until first match. No match is 401. Matching key lacking the required scope is 403, without failure-budget consumption or usage update. Unknown MCP role becomes null in the result. [S05](#s05) |
| Failure budget | Missing header, malformed token and unmatched token consume `api:key-fail` by trusted client IP. Preset is 20 per 60 seconds; backend failure fails closed. Denial is 429 or 503 plus retry/rate headers; helper supplies the authentication-failure message even for 503. Successful comparison and scope denial do not consume this budget. The limiter is checked **after** candidate/bcrypt work for a syntactically valid wrong token. [S05](#s05), [S06](#s06) |
| Usage write | Every scope-authorized match awaits `apiKey.update({id}, {lastUsedAt: new Date()})` before returning identity/scopes. An update rejection rejects authentication. There is no throttle or local catch. [S05](#s05) |
| Revocation / expiry | Ordinary revocation sets active false then audits. Connector revocation and audit share a transaction; person-wide revocation only targets connector-named keys. Authentication consults active/expiry at candidate read: an already-started authentication can finish after revocation or expiry. No later check exists in this helper. [S01](#s01), [S07](#s07), [S05](#s05) |
| MCP dispatch | `resolveMcpAuth` detects a trimmed bearer beginning `cos_`, but passes the original request to validation with required `mcp` scope. It translates error responses to JSON-RPC, status preserved, 401 code -32001/WWW-Authenticate and other status code -32003; it does not copy the helper's retry/rate headers. Non-cos tokens and cookies follow the separate Clerk path. [S08](#s08) |
| Connector access | After successful key validation (and current usage write), connector-named keys recheck their creator's current account access. A per-process 60-second cache applies; missing/off account denies 403, lookup failure 503, and non-site-admins lose homepage-write scope. Preserve this ordering and cache. [S08](#s08), [S09](#s09) |
| MCP request / tool authorization | POST then consumes `mcp:principal` for the returned key id, 60/minute, durable backend by default in production (existing explicit override remains), and fail-open on store error. JSON parsing and tool dispatch follow. Tool tier, event scope, denylist/content restrictions and extra scopes remain separate checks. Authentication can therefore succeed and update usage even if the downstream operation fails. Route catch maps unexpected exceptions through the error registry. [S10](#s10), [S11](#s11) |
| HTTP callers | Direct callers and required scopes are exhaustively listed below. They return auth responses immediately and apply event restrictions in their handlers. `validateApiKey` does not catch storage exceptions: each v1 route's surrounding catch retains its existing route-specific 500 `apiError` message, except check-in, whose POST and GET catches retain `{success: false, message: "Internal server error"}`. Only the MCP route maps an unexpected exception through the shared error registry. No additional successful-call limiter is inside `validateApiKey`; do not introduce one during this migration. [S10](#s10), [S12](#s12), [S13](#s13) |

Direct runtime call-site inventory (`rg -n 'validateApiKey' src`, excluding imports,
comments and inventories); pairs are read/write unless stated otherwise:

| File under `src/app/api/v1/` | Call lines and scopes |
|---|---|
| events/route.ts | 35 events:read; 96 events:write |
| events/[slug]/route.ts | 36 events:read; 115 events:write |
| events/[slug]/rooms/route.ts | 38 rooms:read; 109 rooms:write |
| events/[slug]/faq/route.ts | 33 faq:read; 90 faq:write |
| events/[slug]/registrations/route.ts | 93 registrations:read; 187 registrations:write |
| events/[slug]/scholarships/route.ts | 67 scholarships:read; 162 scholarships:write |
| events/[slug]/stats/route.ts | 18 events:read |
| events/[slug]/checkin/route.ts | 63 and 216 checkin:write (POST/GET); POST also supports its existing session fallback |

The other runtime caller is `src/lib/mcp-auth.ts:91` [S08](#s08). These paths are
linked at their source lines in [S12](#s12). Registry error mapping is [S13](#s13).
Issuance callers are the MCP `createApiKeyTool` handler (which also denies
content-only human principals) and the OAuth token route through
`exchangeAuthorizationCode`; the maintenance CLI is a third direct issuer. [S24](#s24), [S03](#s03)

REST helper failures use `{success: false, data: null, meta: null, error}` with
“Missing or invalid Authorization header”, “Invalid API key”, or
“Missing required scope: <scope>”. Limiter denial instead uses `{error}` plus
retry/rate headers. Storage exceptions remain uncaught inside `validateApiKey` and
are not converted to invalid-token responses. Each ordinary v1 caller then returns
its existing route-specific `apiError(..., 500)` envelope and message; check-in
instead retains `{success: false, message: "Internal server error"}`. Only the MCP
route maps the exception through `errorResponseFromUnknown`. [S05](#s05), [S06](#s06), [S10](#s10), [S12](#s12), [S13](#s13)

## Proposed dual-hash protocol (not implemented)

Keep the existing token grammar and entropy. Do not introduce a token-embedded id,
normalize token text, truncate a digest, or expose any hash as a bearer credential.
Let `D(id, token)` be full HMAC-SHA-256 under server material selected by an
immutable, nonsecret configuration id. Use UTF-8 domain-separated payload
`conference-os/api-key/lookup/v1` followed by NUL and the exact token bytes;
store a canonical 64-character lowercase hex digest. The id selects material,
not a user, and must never be reused for different material.

Issue #414 AC1 binds this design to keyed HMAC. Because tokens contain 192 random
bits, unkeyed SHA-256 would also provide indexed lookup and resistance to a
read-only database disclosure, without secret custody, rotation, retirement, or
key-ring availability costs. HMAC additionally prevents an actor with database
write access but without server material from computing a valid HMAC for a token
that actor chose. **That property is bounded to HMAC verification, not the whole
verifier while legacy-only rows remain accepted.** A DB writer can insert a chosen
bcrypt credential or erase a row's HMAC representation and replace its bcrypt hash
and prefix, then authenticate through legacy fallback. With unlimited legacy
acceptance this bypass persists indefinitely. HMAC also does not bind mutable
scope/role fields. AC1 selects keyed HMAC, but does not establish whole-verifier
DB-writer protection during compatibility. D4 must explicitly settle the legacy
acceptance cutoff and allowed issuance modes; D2/D3/D4 retain custody, retention,
and rollback decisions. A row-created-at cutoff alone is not a defense against a
writer who can also change that timestamp. Ending legacy acceptance (or a separately
approved boundary the DB writer cannot forge) is required before claiming that
stronger credential-planting protection. No cutoff or new policy is chosen here.

1. Parse exactly as today. Capture auth time once. Compute a digest for each
   allowed verifying id exactly once and retain it for candidate comparison
   (bounded ring; no id is carried by existing tokens).
   Query indexed `(secret id, digest)` candidates with current active/expiry
   predicates. Do not cache authorization records across requests.
2. For each returned candidate, enforce canonical lowercase-hex length and
   encoding at the representation boundary, then constant-time compare its stored
   digest with the retained digest from step 1 using existing `timingSafeCompare`.
   Do not recompute the HMAC. Database equality is candidate selection, **not** the
   verification contract. A malformed stored digest, mismatch, or stored unknown
   or retired id denies that row only as an invalid credential, never tries its
   retained bcrypt hash. An ordinary digest mismatch in a colliding prefix bucket
   is a skip, not a failed request. Charge the existing `api:key-fail` budget **once
   per request only if no candidate authenticates**, after exhausting eligible
   candidates; never per row, on eventual success, or on a matching key's scope
   denial. A key-ring/configuration fault (missing or invalid required material,
   malformed ring, or duplicate configured ids) instead makes the verifier unhealthy.
   It throws the fixed service error specified below, without a failure-budget
   charge. Validate the entire required ring before any candidate authentication:
   even a valid legacy-only bcrypt key fails closed while the ring is unhealthy.
3. If no HMAC candidate matched and the ring is healthy, query the existing prefix
   bucket, retaining active/expiry checks and all colliding candidates. A concurrent
   request may have migrated a row between these two reads: apply the canonical
   storage boundary and compare against that allowed id's retained digest; use
   bcrypt **only for rows
   still legacy-only**. Filtering all migrated rows out of the second read would
   cause a false denial in this race. Compare legacy bcrypt candidates sequentially
   exactly as today; never take only the first prefix match. Preserve required-scope
   checking and every caller's existing exception propagation and error envelope:
   do not catch storage exceptions inside `validateApiKey`; retain each v1 route's
   route-specific 500 response, including check-in's distinct body, and retain only
   the MCP route's shared-registry mapping.
   Do not backfill from bcrypt hashes: only a successfully verified plaintext
   token can produce its new digest. Scope denial does not trigger migration.
4. After successful legacy comparison and required scope, attempt a bounded,
   conditional migration to the writing id. Keep bcrypt unchanged. Treat a failed
   migration as a recoverable optimization failure: return the independently
   authenticated result, emit only an aggregate failure counter, retry on a future
   successful legacy call. Do not retain plaintext for retry or put it in a job.
   A short awaited CAS is acceptable on this **first legacy use only**; steady
   HMAC auth performs no migration write. If latency warrants later deferral, the
   callback may receive only precomputed digest/id/expected legacy hash, never token.
5. Concurrent first use: CAS includes row id, expected bcrypt representation,
   absence of HMAC representation, active true and nonexpired at write time. One
   writer wins. Zero rows is a benign race; reread if needed to distinguish already
   migrated from deleted/revoked without changing the already-made auth decision.
   A unique conflict must be reread and verified as the same key; never overwrite
   another key or accept solely because an insert conflicted. No upsert may
   resurrect a deleted key. A side-table insertion must lock/check the parent in
   the same transaction and use its transaction client throughout.
6. If an old-secret HMAC candidate verifies, CAS its representation to the current
   id using the presented token. Use the same concurrency/failure rules. Readers
   on all instances must understand both ids before the writing id changes.
   Alternative A replaces the expected old id/digest atomically; B installs the
   current representation under parent/id uniqueness and retains allowed previous
   rows until their retirement window closes. For A, every HMAC-aware reader,
   including a rollback reader, must retain valid material for every id on a
   still-accepted row. Reverting the writing id does not undo replacements; retained
   bcrypt cannot rescue an unknown-id row in a dual reader. See the rollback invariant
   below; A/B and the retention duration remain owner-held.
7. Both ordinary and OAuth issuers (and the CLI) must initially persist bcrypt
   **and** HMAC atomically. No half-written new key may be returned. In a declared
   legacy-only rollout/rollback mode, issuance remains bcrypt-only; a missing
   required HMAC configuration in dual mode fails issuance, never silently changes
   its mode. Ordinary and OAuth scope/TTL behavior remains exactly as observed.

### Verifier-unhealthy caller contract (proposed, not implemented)

The verifier **throws** `appError("ERR_API_004")` with the registry's fixed
`"Internal server error"` message, no cause, raw configuration, or database text.
It does not return a `NextResponse`. This deliberately uses existing catch paths:
no ring error is misclassified as invalid credentials, a syntax/domain error, or a
storage exception. Actual storage exceptions retain their current propagation.
All entries below are HTTP **500**, with no authentication-failure limiter charge
or retry/rate-limit headers added by this fault. The REST envelope is exactly
`{success: false, data: null, meta: null, error: <message>}`:

| Caller under `/api/v1` | Fixed REST `error` message |
|---|---|
| GET /events | Failed to fetch events |
| POST /events | Failed to create event |
| GET /events/[slug] | Failed to fetch event |
| PATCH /events/[slug] | Failed to update event |
| GET /events/[slug]/rooms | Failed to fetch rooms |
| POST /events/[slug]/rooms | Failed to create room |
| GET /events/[slug]/faq | Failed to fetch FAQ items |
| POST /events/[slug]/faq | Failed to create FAQ item |
| GET /events/[slug]/registrations | Failed to fetch registrations |
| POST /events/[slug]/registrations | Failed to create registration |
| GET /events/[slug]/scholarships | Failed to fetch scholarship applications |
| POST /events/[slug]/scholarships | Failed to create scholarship application |
| GET /events/[slug]/stats | Failed to fetch event stats |

Check-in POST/GET instead return exactly
`{success: false, message: "Internal server error"}` at 500. A ring fault thrown
on check-in's API-key branch cannot fall through to its session alternative.
MCP POST/GET catch the thrown fault and use `errorResponseFromUnknown`, returning
exactly `{error: "Internal server error", code: "ERR_API_004"}` at 500. This is
**not** a JSON-RPC envelope: `resolveMcpAuth` rewrites returned auth responses,
not thrown errors. Non-API-key Clerk/session paths remain outside this verifier.
The unhealthy ring blocks all API-key authentication, including legacy-only keys;
a stored unknown/retired id instead skips only that row without bcrypt fallback.

A migration never writes scopes, role, event, expiry, creator or active status.
Bearer replay remains possible until expiry/revocation, as today; this is not a
nonce protocol. Preserve the existing candidate-read authorization boundary for
concurrent revocation: later reads deny, in-flight reads may complete. Conditional
migration must not undo revocation. A stronger linearizable revoke policy would
be a separate owner decision, not an incidental change here.

### Minimum storage alternatives — schema approval still required

| Alternative | Minimum representation / constraint | Tradeoff |
|---|---|---|
| A: additive columns | Nullable digest + nullable secret id on `ApiKey`, both absent or both valid; indexed unique id/digest pair; existing bcrypt retained | Simplest dual read and CAS; one active HMAC representation per key, so rotate on successful use. Requires reviewed additive schema migration. |
| B: related lookup records | Parent-key FK, algorithm/version, secret id and digest; unique id/digest; unique parent/id; parent deletion cascade | Supports overlapping digests per key and gradual retirement; more joins, transactional parent checks and explicit cleanup. Requires reviewed additive schema migration. |
| C: tagged envelope in existing `keyHash` | Version, bcrypt, secret id, HMAC encoded in existing string | No new column, but still a storage-format policy change. Existing bcrypt readers cannot read it, and indexed HMAC lookup is unavailable without additional index/schema work. **Not recommended:** fails the simple rollback/indexed-lookup requirements. |

Adding only a prefix index may improve legacy SQL but does not supply HMAC storage.
Do not silently overload `keyPrefix`, `name`, scopes or another field. D1 requires
an explicit A/B choice and exact constraints from the schema owner; the subsequent
migration must preserve existing rows and bcrypt values. No alternative is approved.

## Secret inventory and rotation boundary

“Configured” here means **declared and consumed in repository source/docs**, not
confirmed present in any running environment. No environment or secret values were
read. The existing registry [S14](#s14) and deployment/encryption runbook [S18](#s18) establish:

| Existing source / mechanism | Current semantics / id support | Reuse assessment |
|---|---|---|
| NEXTAUTH_SECRET, fallback CLERK_SECRET_KEY | Shared capability signing resolver chooses first nonblank value; deployed fallback fails closed; no key id/ring. OAuth consent signs with these too. [S15](#s15), [S16](#s16) | Shared app signing is the closest candidate, but rotation coupling and lack of purpose separation/ring are insufficient as-is. Clerk material is a provider credential, not an app-owned API-key root. |
| CONFIRMATION_TOKEN_SECRET, EVENT_ACCESS_SECRET | Feature overrides, otherwise shared signing chain; confirmation links and event-access cookies, no verification ring. [S17](#s17) | Different capability lifetimes; do not borrow them. |
| COMM_PREFERENCE_TOKEN_SECRET | Preference-link signing, falling back to Clerk; absent/placeholder material refuses issuance; no id/ring. [S22](#s22) | Different consent capability and lifetime; no reuse. |
| TEST_MODE_SECRET | Optional test-mode cookie override, then confirmation/shared signing chain; no ring. [S23](#s23) | Different capability; no reuse. |
| SECRETS_ENCRYPTION_KEY | AES-256-GCM integration/field encryption; 32 decoded bytes; `enc:v1:` is format version, **not secret id**. One configured decryption key. [S18](#s18) | Do not repurpose encryption material or assume ciphertext version provides rotation. Retention is tied to stored PII/integrations. |
| DATA_SUBJECT_ERASURE_KEY | Purpose-separated HMAC for erasure aliases/ledger; minimum 32 bytes and fail-closed validation; `dsr1.` is a ledger format marker, not a ring id. [S19](#s19) | Do not couple revocable API credentials to persistent erasure references. |
| CRON_SECRET | Bearer equality for scheduled routes; no API-key ring. [S20](#s20) | Wrong purpose and exposed to scheduler; no reuse. |
| STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET, RESEND_API_KEY / RESEND_WEBHOOK_SECRET, INNGEST_EVENT_KEY / INNGEST_SIGNING_KEY | Provider API, webhook or event credentials in the registry (also TWILIO_AUTH_TOKEN and UPLOADTHING_TOKEN). Provider-managed verification is not an application API-key keyring. [S14](#s14) | Do not reuse. Likewise external integration API keys are outbound credentials. |
| MCP_SYNTHETIC_CHECK_API_KEY | An ordinary bearer key used by monitoring, not a root HMAC secret. [S14](#s14) | Never use one API key to derive the others. |

Reuse is recommended **only if** an owner can establish an app-owned root's
independent lifecycle, explicit domain-separated derivation, isolation from provider
and encryption uses, adequate entropy and durable id-based old-material retention.
Source evidence does not currently establish those properties. Prefer an owner-selected
purpose-specific source. This document names neither a new variable nor a secret
policy; D2 must specify the actual source and loading interface before coding.

Proposed rotation sequence: provision current and previous material to all readers;
validate the complete ring; switch issuance/migration to the current writing id;
and migrate only on successful auth. Before the final coverage check, establish an
owner-approved write fence or drain barrier for the previous representation: stop
previous-representation writers, drain every write that began before the barrier,
and reject or abort any stale CAS that reaches its commit point afterward. Only then
count remaining representations by id in restricted administrative queries and
retire previous material when the count is zero and its coverage obligation has
ended. The check and telemetry stay aggregate: do not log row ids, key ids, key
material, subjects or record contents. Keep the barrier through retirement so no
previous representation can commit after the final check. Rollback before retirement
must cancel retirement and retain compatible readers/material before deliberately
lifting or replacing the barrier; rollback after retirement must not re-enable an
old-writing build or mode unless the required material and compatibility are safely
restored under the owner-approved procedure.
Nonexpiring legacy keys mean **no finite retirement window can be inferred**. D3
must choose retain-until-migrated versus deliberate revoke/reissue and the exact
window. Old material cannot derive a new digest without the plaintext token.

Unknown/missing required id, invalid material, or duplicate ids makes dual mode
unhealthy: throw the fixed verifier-unhealthy error above, no public
fallback, no opportunistic downgrade. Existing legacy-only operation can remain in
its deliberately selected phase before enabling HMAC. Rollback must explicitly
select a compatible build/mode; it is never triggered by a malicious token or
configuration exception. Keep old material through the rollback window. If material
is compromised, owner-directed revocation/reissue takes precedence over availability;
restoring compromised material is not a safe rollback.

In that configuration paragraph, an unknown or missing **required configured** id
means a malformed declared ring, not a value found on one stored row. A missing or
invalid required material value, malformed ring, or duplicate configured id makes
the verifier unhealthy and throws the fixed verifier-unhealthy error above,
including for legacy-only keys, without bcrypt fallback or an `api:key-fail` charge. In contrast, a stored row
carrying an unknown or retired id is a row-local invalid credential: deny only that
candidate, never bcrypt-fallback, and leave unrelated valid API keys usable. Only
if no candidate authenticates does the request consume one `api:key-fail` attempt.

## `lastUsedAt`: post-response, at most once per rolling minute

Reuse Next.js `after()` already used by [S21](#s21). The public
[`after` reference](https://nextjs.org/docs/app/api-reference/functions/after)
describes work after the response and the platform's default/configured maximum
route duration. Use that public reference rather than an installation-local docs
path, which varies across Next 16 distributions.
Treat callbacks as best-effort in-process work: this proposal supplies no durable
queue or retry on process termination. Loss assumptions below are requirements
for D5 approval, not a delivery guarantee from the framework.
Schedule immediately after the existing required-scope success point; downstream
MCP connector/tool denial still counts as usage, as it does now.

The callback holds only internal row id and scheduling time, never token/hash/key
material. Catch both scheduling exceptions and callback rejections. Do not copy the
existing recovery-email helper's detached fallback: if `after` is unavailable,
skip and count it; nothing should start synchronously or be awaited by auth.

Database enforcement uses the existing nullable usage field: one conditional
UPDATE sets `lastUsedAt` with the explicit UTC database expression
`clock_timestamp() AT TIME ZONE 'UTC'`, only when it is null or at least 60
seconds older than that same database-clock basis. Prisma maps the existing
PostgreSQL `TIMESTAMP(3)` without time zone as UTC, so implicit session-local
conversion is incorrect when the session `TimeZone` is not UTC. The UPDATE must
return the persisted UTC `lastUsedAt`. Use the PostgreSQL clock at row
update/recheck (not application clocks, minute buckets, or stale callback timestamps)
and an atomic predicate rechecked after competing row locks. Test actual PostgreSQL
semantics, including a lock waiter and a non-UTC session, before choosing the exact
SQL. Interpret the
bound as successive persisted timestamp advances at least 60,000 ms apart; transaction
commit delivery can be delayed. If the owner instead requires physical commits at
least 60 seconds apart under arbitrarily stalled transactions, this scheme cannot
promise that and requires a different approved design. No new storage is needed
for the proposed timestamp-advance contract.

An optional bounded per-process map coalesces in-flight callbacks by row id.
For a successful committed UPDATE returning a persisted UTC timestamp, record
monotonic `t0` immediately before submitting the UPDATE and `t1` when its committed
result arrives. Suppress new schedules for at most
`max(0, 60_000 - (t1 - t0))` milliseconds from `t1` (equivalently, only until
`t0 + 60_000`). This subtracts the entire query/lock/commit delivery duration;
it may retry early, and the database predicate remains authoritative. Never
compare the returned DB timestamp to `Date.now()` or convert it into a local
wall-clock deadline. The returned value confirms a write, not a local clock epoch.
A result arriving 60 seconds or more after submission adds no suppression.
This conservative monotonic rule is a D5 proposal, not an approved policy.
A database no-op or failure must not start or extend suppression: clear the pending
entry in `finally`, so later use can schedule immediately. Bound pending entry
lifetime and map size; eviction, processes and restarts cannot weaken the database
predicate. The same monotonic clock measures start, completion and later checks;
wall-clock skew/steps cannot extend suppression. No extra durable limiter write
per authentication is proposed. Database-clock jumps and callback delays can still
make wall-clock usage approximate; D5 must accept that consequence or request a
different design. The timestamp-advance contract is not a physical-commit interval.

Proposed accepted loss: under healthy scheduling, usage resolution is about one
minute plus callback delay. A process crash/shutdown/max-duration timeout may lose
all pending observations since its last successful callback, including a lone final
use **permanently**. Repeated failure can leave arbitrarily stale usage; there is
no guaranteed one-minute crash-loss bound. Restarts rebuild empty maps; next use
retries against persisted time. Graceful shutdown relies on `after` lifetime support,
not a custom timer or blocking flush. Database failures never fail authentication.
D5 approval must name both consumers: `listApiKeys` returns `lastUsedAt` for the
key list [S01](#s01), and `isUnusedConnection` uses `lastUsedAt ?? createdAt` for
the unused-connector flag [S07](#s07). Repeated callback failure can therefore mark
an actively used connector unused and expose it to revocation by an organizer
acting on that flag. Stale list timestamps can also mislead usage decisions.
This exact consequence remains owner-held under D5; a later implementation must
update the guide. Restoring synchronous writes only repairs timestamps on future
use; it cannot recover lost observations or undo an organizer's revocation.

Emit aggregate counts for scheduled/coalesced/written/no-op/dropped/failed, plus
callback-duration and authentication-path histograms. Use fixed operation/outcome
labels only. Never log tokens, digests, key material, key ids, prefixes, creator,
event, IP or other subject identifiers; do not forward raw DB errors or SQL arguments
to logger/Sentry. These counters describe usage loss without changing auth budgets.

## Threat model

| Threat | Design treatment / residual exposure |
|---|---|
| DB-only disclosure | Random 192-bit tokens remain impractical to guess; HMAC adds server-material separation. Prefix leaks 32 token bits today. Keeping bcrypt for rollback retains its existing offline verifier exposure. |
| Timing probes | Fixed-format digest verification uses canonical constant-time compare; no JavaScript digest equality as final verifier. Whole-request latency is not constant: misses, DB work, bcrypt fallback and migration differ. Do not claim otherwise. |
| Prefix collision / CPU exhaustion | Legacy fallback must handle every matching candidate. Current failure budget runs after bcrypt; preserve it, document residual cost rather than altering policy here. |
| DB tampering or root compromise | HMAC is not a signature over scope/role fields. A DB writer can change authorization data and, while legacy-only acceptance remains enabled, plant a chosen bcrypt key or erase HMAC fields to downgrade a row. HMAC-only verification prevents computing a chosen-token digest without material, not these compatibility attacks. Server compromise can capture live tokens. This migration does not solve those threats. |
| Races / replay | No cached active decisions, no resurrecting upsert, unchanged replay and revocation snapshot semantics, atomic migration and usage predicates. |
| Secret loss / downgrade | Explicit compatibility mode, retain bcrypt and verification ids, fail closed in dual mode; no silent fallback for malformed HMAC records. Erasing the representation entirely still reaches legacy fallback; D4 must settle the acceptance cutoff/issuance rule before a whole-verifier DB-writer claim is possible. |
| Telemetry leakage | Only fixed labels and aggregate measurements; no raw errors, hashes or identifiers. |

## Staged delivery and rollback

1. **D1 now:** design plus synthetic benchmark only. Record owner decisions; no
   implementation or hosted action is implied by merging this packet.
2. **Approved preparation:** schema owner adds selected storage and constraints in
   a separate reviewed schema PR; owner provisions selected secret source through
   the normal controlled process. Verify replay/drift and rollback compatibility.
3. **Compatibility readers:** red-first implementation tests, deploy dual-capable
   readers while issuance remains bcrypt-only. Validate ring coverage before writes.
4. **Dual write / migrate:** enable both issuers and CLI; retain bcrypt for every
   new/migrated key. Observe aggregate HMAC/legacy latency, migration failures,
   unchanged auth denial/rate outcomes and usage-write counts. Do not publish hosted
   improvements until measured under an authorized environment and load profile.
5. **Retirement:** after the owner-approved window, fence or drain old-representation
   writers, wait for pre-barrier writes to finish, and take the final aggregate
   coverage check. Only zero coverage permits retiring old material, and the barrier
   must prevent a late old-representation commit. HMAC-only issuance/removal of
   bcrypt is a separately reviewed policy/schema step, not part of the first transition.

Rollback invariant for A: every HMAC-aware reader must retain valid material for
**every id referenced by any still-accepted row**, including ids introduced after
the rollback build. Reverting the writing id alone does not restore an overwritten
old digest. Fence/drain new-id writers and prove zero remaining accepted rows for
that id before removing its material; otherwise a dual-reader rollback strands
those keys and must be rejected as incompatible. Retention lasts through both
coverage and the owner-approved rollback window, whichever ends later. Nonexpiring
or unused keys can require indefinite retention unless deliberately revoked/reissued.
D1/D2/D3/D4 still hold A/B, material custody, retention duration and rollback window.
B needs its own coverage proof; this invariant does not select A or B.

Rollback to the original bcrypt-only reader is a distinct compatibility path:
disable migration/dual issuance through the approved rollout mechanism, leave
additive storage intact and keep every bcrypt hash and required secret id for a
subsequent dual-reader rollout. It restores legacy downgrade exposure too.
Reverting to the current code also restores its synchronous usage writes; that cost/failure behavior is known.
Rollback after HMAC-only issuance cannot use today's reader: it requires a retained
dual reader and matching material, or explicit revoke/reissue. Never drop storage,
rewrite bcrypt, or “recover” tokens from digests. Provisioning, switches and deadlines
remain owner decisions; no feature flag or variable is invented here.

## Red-first implementation acceptance map

Every row below describes **future tests**, not coverage delivered by D1. First
make the relevant assertion fail against the baseline/partial implementation, then
implement; preserve existing assertions and error envelopes except the exact D5
assertions identified below. Use synthetic fixtures, fake clocks/schedulers and a
disposable local PostgreSQL for database concurrency.

If and only if the owner approves D5, three current `tests/unit/api-auth.test.ts`
contracts become deliberate behavior changes: the assertions that authentication
awaits a synchronous `update`, writes `lastUsedAt: new Date(FROZEN_MS)` from the
application clock, and rejects authentication when that update rejects. Replace
them red-first with response-before-callback, database-UTC-clock, and write-failure-
independence assertions; do not quietly delete or weaken them, and do not claim
their behavior remains unchanged before D5 approval.

| Acceptance | Required failing evidence before implementation | Expected test scope |
|---|---|---|
| Candidate selection / issuance | Put migrated mismatches and unknown/retired-id rows before a valid legacy candidate in one prefix bucket: authenticate with zero failure-budget calls, including more than 20 repetitions. With no authenticating candidate, assert exactly one charge regardless of bucket size; scope denial charges zero. Under a healthy ring, all three issuers produce atomic dual records; HMAC lookup uses allowed id/digest and retains scopes/TTL/token format | Existing api-auth and MCP OAuth unit suites; new api-key lifecycle unit suite |
| Constant-time contract | Exactly one HMAC computed per allowed ring id and retained through lookup; canonical lowercase-hex storage checks precede `timingSafeCompare(stored, computed)`; same/wrong byte at first/middle/last and invalid length/encoding reject without throw. Spy on primitive/helper contract, **no timing threshold assertion** | HMAC signing helper tests; proposed API-key hash unit suite |
| Wrong token / inactive / expiry | Wrong token, colliding prefix, revoked key and expiry equal to now deny; failed attempts consume exactly current budget; no migration/usage on failures | Existing api-auth tests, rate-limit suites, local auth integration |
| Authorization parity | Scope denial remains 403 and does not consume failure budget; event/role/connector restrictions and JSON-RPC/REST errors/headers unchanged; success MCP limiter still fail-open | Existing mcp-auth-resolver, mcp-key-scope, mcp-route-rate-limit, mcp-www-authenticate suites and v1 callers |
| Legacy migration | Valid legacy authentication produces HMAC only after comparison and required scope; retains bcrypt. Wrong/scope-denied token never migrates | API-key hash/auth unit and integration suites |
| Concurrent first use | Barrier-synchronized two valid auths, same row; exactly one representation, both valid. Force migration between HMAC miss and prefix read: neither request falsely denies. Include revoke/delete during CAS, unique conflict with another row, and rotation versus migration; no resurrection or authorization-field changes | Proposed local API-key migration integration suite with actual constraints/transactions |
| Migration failure | Timeout, DB rejection, CAS zero and unique conflict preserve independently valid auth; future call retries; no plaintext queued/logged | Auth unit and migration integration suites |
| Rotation / fail closed | Current and previous ids verify; successful old-id use migrates; missing/invalid required material, malformed ring, and duplicate configured ids make the verifier unhealthy and throw the fixed `ERR_API_004` error without bcrypt or `api:key-fail`, even for a valid legacy-only key. Assert all REST messages/envelopes, check-in POST/GET and MCP POST/GET exactly as specified above. Separately, a stored unknown/retired id skips only that row without bcrypt fallback; charge exactly once only when no candidate authenticates, and leave another valid key usable. Failed rotation write leaves old verification usable. Barrier-synchronize a previous-representation CAS paused before commit: after the write fence/drain completes, it cannot commit; the final aggregate coverage check runs after the drain, and retirement occurs only on zero coverage. Rollback cannot re-enable that writer across the fence without first restoring compatible material/readers under the approved procedure | Hash/auth unit and migration integration suites |
| Usage throttle | Many callbacks/processes, minute-boundary calls 1 ms apart, null value, 59,999/60,000 ms boundaries, restarts, map eviction and DB lock wait: timestamp advances at least 60,000 ms apart. With PostgreSQL session `TimeZone` set non-UTC, assert the `TIMESTAMP(3)` value is stored/read as UTC and the 60-second predicate uses that same UTC basis across an old application-clock row. Force a database no-op immediately before the persisted timestamp's eligibility boundary, then prove it adds no suppression and the first eligible later use schedules a write. Inject monotonic and wall clocks separately: ±5-minute wall skew and forward/backward wall-clock steps leave suppression unchanged. For UPDATE round trips of 0, 15, and 65 seconds, assert at most 60, 45, and 0 seconds of suppression after the committed result, expiring at monotonic submission + 60 seconds. Delayed callback start does not backdate the DB write; no-op/failure adds zero suppression. Do not compare DB timestamps to application wall time | Proposed usage unit and actual PostgreSQL usage integration suites |
| Response independence | Deferred callback promise never resolves, write rejects, scheduler throws: auth resolves first with same identity; assertions inspect response before releasing callback; downstream MCP denial keeps scheduling point | Usage unit and MCP route suites with injected scheduler |
| Loss / telemetry | Drop callbacks on simulated crash/shutdown and repeated failures; show stale `listApiKeys` output and `isUnusedConnection` flagging an actively used connector unused. Document resulting organizer revocation risk; next use recovers only if still active, and rollback cannot restore lost observations or revoked access. No false guarantee of finite crash loss. Capture all telemetry and assert only allowed fixed labels, no fixture secrets/identifiers | Usage unit suite |
| Rollback | Dual-issued and migrated tokens authenticate under original bcrypt reader; active/expiry/scope remain effective; new HMAC-only record rejects old-reader rollout prerequisite. For A, migrate one key and issue another under a new id, revert only the writer, then run a dual reader: both authenticate with retained new-id material; a reader lacking it denies with no bcrypt and fails the rollback prerequisite. Fence/drain before zero-coverage removal, and prove no late writer restores that id. Test the owner-selected legacy cutoff/issuance rule when approved; demonstrate planted legacy credentials remain accepted before it, so compatibility is not claimed to prevent DB-writer forgery | Local compatibility integration and auth unit suites |
| Latency | The standalone synthetic CPU sample below is not production verification. After implementation, separately measure actual authentication, storage/migration/callback and concurrent load costs with distributions/sample counts and no wall-clock test thresholds | Later authorized production-path integration benchmark; D1 supplies no such proof |

Expected later implementation files: `src/lib/api-auth.ts`, `src/lib/api-keys.ts`,
`src/lib/mcp-oauth.ts`, `scripts/mint-mcp-key.mjs`; a proposed API-key helper directory
under src/lib for hashing/storage/usage (names finalized after approval); tests under
tests/unit and tests/integration; selected schema/migration in its own reviewed PR;
matching API/MCP user guide for approximate last use. Existing mcp-auth, ACL and
rate-limit modules should need parity tests, not policy changes. D1 changes only
this document, its index link and the standalone benchmark artifact.

Proposed new test filenames (not yet present or authorized for implementation):

```text
tests/unit/api-key-hash.test.ts
tests/unit/api-key-lifecycle.test.ts
tests/unit/api-key-usage.test.ts
tests/integration/api-key-migration.integration.ts
tests/integration/api-key-usage.integration.ts
```

## Reproducible synthetic CPU sample (not production verification)

The standalone [benchmark](../../tests/load/api-auth-design-benchmark.ts) is outside
the required unit suite. Its default mode checks only the benchmark's fixture and
sketch wiring, without timed loops:

```sh
node --import tsx tests/load/api-auth-design-benchmark.ts
```

Opt in to real timed bcrypt cost-10 comparisons and HMAC computation/comparison:

```sh
RUN_API_AUTH_DESIGN_BENCHMARK=1 node --import tsx tests/load/api-auth-design-benchmark.ts
```

Neither mode calls `validateApiKey`, a database, a route, or a future HMAC verifier.
The bcrypt cases measure sequential primitive comparisons (one candidate and four
colliding-prefix candidates with the match last). The HMAC sketch uses the real
`computeSignature` and `timingSafeCompare` helpers, an asynchronous in-memory map,
and an explicit 64-character lowercase-hex boundary. Its forced found-candidate
mismatch and malformed representations check the sketch only. They are **not**
authentication regression coverage or evidence for the future acceptance map.
Existing production authentication unit assertions remain in `api-auth.test.ts`.

Each timed case has 3 warmups, then 31 bcrypt or 1001 HMAC samples. Each sample
asserts acceptance; p50 is the sorted middle sample. Public deterministic fixtures
are prepared before timing; no configuration, network, database or secret values
are loaded. Only aggregate durations/counts are printed. There is no latency
pass/fail threshold. The previously reported `validateApiKey` mock timings are
removed because the standalone primitive workload is different. Re-run the opt-in
command to obtain the current machine's sample; do not infer application speedups.
DB indexing, parsing, scope checks, usage writes, network latency, rotation ring
size, cold starts, contention and migration remain unmeasured here.

## Pinned source evidence

- <a id="s01"></a>**S01:** [src/lib/api-keys.ts:47–119](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/api-keys.ts#L47-L119); [src/lib/api-keys.ts:135–173](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/api-keys.ts#L135-L173).
- <a id="s02"></a>**S02:** [src/lib/mcp-oauth.ts:534–592](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/mcp-oauth.ts#L534-L592).
- <a id="s03"></a>**S03:** [scripts/mint-mcp-key.mjs:84–110](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/scripts/mint-mcp-key.mjs#L84-L110).
- <a id="s04"></a>**S04:** [prisma/schema.prisma:1761–1779](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/prisma/schema.prisma#L1761-L1779).
- <a id="s05"></a>**S05:** [src/lib/api-auth.ts:16–17](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/api-auth.ts#L16-L17); [src/lib/api-auth.ts:49–145](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/api-auth.ts#L49-L145).
- <a id="s06"></a>**S06:** [src/lib/rate-limit.ts:67–110](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/rate-limit.ts#L67-L110); [src/lib/rate-limit.ts:150–198](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/rate-limit.ts#L150-L198); [src/lib/rate-limit.ts:463–531](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/rate-limit.ts#L463-L531); [src/lib/rate-limit.ts:543–585](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/rate-limit.ts#L543-L585).
- <a id="s07"></a>**S07:** [src/lib/mcp-oauth-connections.ts:63–69](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/mcp-oauth-connections.ts#L63-L69); [src/lib/mcp-oauth-connections.ts:161–207](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/mcp-oauth-connections.ts#L161-L207).
- <a id="s08"></a>**S08:** [src/lib/mcp-auth.ts:42–166](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/mcp-auth.ts#L42-L166).
- <a id="s09"></a>**S09:** [src/lib/mcp-connector-access.ts:15–56](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/mcp-connector-access.ts#L15-L56).
- <a id="s10"></a>**S10:** [src/app/api/mcp/route.ts:19–96](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/app/api/mcp/route.ts#L19-L96).
- <a id="s11"></a>**S11:** [src/lib/mcp-server.ts:194–273](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/mcp-server.ts#L194-L273); [src/lib/mcp-acl.ts:210–284](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/mcp-acl.ts#L210-L284).
- <a id="s12"></a>**S12:** [src/app/api/v1/events/route.ts:35–96](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/app/api/v1/events/route.ts#L35-L96); [src/app/api/v1/events/[slug]/route.ts:36–115](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/app/api/v1/events/%5Bslug%5D/route.ts#L36-L115); [src/app/api/v1/events/[slug]/rooms/route.ts:38–109](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/app/api/v1/events/%5Bslug%5D/rooms/route.ts#L38-L109); [src/app/api/v1/events/[slug]/faq/route.ts:33–90](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/app/api/v1/events/%5Bslug%5D/faq/route.ts#L33-L90); [src/app/api/v1/events/[slug]/registrations/route.ts:93–187](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/app/api/v1/events/%5Bslug%5D/registrations/route.ts#L93-L187); [src/app/api/v1/events/[slug]/scholarships/route.ts:67–162](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/app/api/v1/events/%5Bslug%5D/scholarships/route.ts#L67-L162); [src/app/api/v1/events/[slug]/stats/route.ts:18–18](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/app/api/v1/events/%5Bslug%5D/stats/route.ts#L18-L18); [src/app/api/v1/events/[slug]/checkin/route.ts:63–216](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/app/api/v1/events/%5Bslug%5D/checkin/route.ts#L63-L216).
- <a id="s13"></a>**S13:** [src/lib/errors.ts:550–568](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/errors.ts#L550-L568).
- <a id="s14"></a>**S14:** [scripts/bootstrap.ts:163–206](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/scripts/bootstrap.ts#L163-L206).
- <a id="s15"></a>**S15:** [src/lib/hmac-signing-secret.ts:29–65](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/hmac-signing-secret.ts#L29-L65); [src/lib/hmac-signing-secret.ts:82–208](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/hmac-signing-secret.ts#L82-L208).
- <a id="s16"></a>**S16:** [src/lib/mcp-oauth.ts:419–454](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/mcp-oauth.ts#L419-L454).
- <a id="s17"></a>**S17:** [src/lib/confirmation-token.ts:37–46](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/confirmation-token.ts#L37-L46); [src/lib/event-access.ts:41–47](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/event-access.ts#L41-L47).
- <a id="s18"></a>**S18:** [src/lib/secrets-encryption.ts:30–88](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/secrets-encryption.ts#L30-L88); [src/lib/ciphertext-format.ts:5–9](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/ciphertext-format.ts#L5-L9); [docs/runbooks/field-encryption.md:20–60](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/docs/runbooks/field-encryption.md#L20-L60).
- <a id="s19"></a>**S19:** [src/lib/data-subject-rights/alias.ts:23–81](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/data-subject-rights/alias.ts#L23-L81).
- <a id="s20"></a>**S20:** [src/lib/middleware/routes.ts:66–103](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/middleware/routes.ts#L66-L103).
- <a id="s21"></a>**S21:** [src/lib/registrations/recovery-email.ts:64–79](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/registrations/recovery-email.ts#L64-L79).
- <a id="s22"></a>**S22:** [src/lib/comm-preferences.ts:506–550](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/comm-preferences.ts#L506-L550).
- <a id="s23"></a>**S23:** [src/lib/test-mode-server.ts:40–51](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/test-mode-server.ts#L40-L51); [signing-material retention guidance](../../docs/user/self-hosting.md).
- <a id="s24"></a>**S24:** [src/lib/mcp-tools/handlers/system.ts:64–92](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/mcp-tools/handlers/system.ts#L64-L92); [src/app/api/oauth/token/route.ts:73–103](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/app/api/oauth/token/route.ts#L73-L103); [src/lib/mcp-oauth.ts:709–744](https://github.com/The-AIE/Conference-OS/blob/a1fb22a08bbb4409b52ac92833b4bb808bb7096a/src/lib/mcp-oauth.ts#L709-L744).
