# Rate limiting — durable production control (#688)

Operational ownership: **platform / security** (Mark). Application owner for
presets and call-site coverage: any agent touching public mutations must use
`@/lib/rate-limit` and keep this runbook accurate.

## Decision (owner-approved path)

| Option | Status | Why |
| --- | --- | --- |
| **Neon / Postgres bucket (`RateLimitBucket`)** | **Selected** | Already in the stack. No new vendor, secrets, or billing. Shared across Vercel instances; survives cold starts. |
| Upstash / Vercel KV / Redis | Not selected | New secret surface + billing; not in tree. |
| Vercel Firewall only | Supplement only | Good edge DDoS layer; cannot express per-bucket app presets (register vs track vs AI). |

Local and automated tests keep the **in-memory** fixed-window store. Production
**must not** silently fall back to memory when the durable store errors.

## Backends

| Env | Default backend | Override |
| --- | --- | --- |
| `VERCEL_ENV=production` or `NEXT_PUBLIC_APP_ENV=production` | `db` | `RATE_LIMIT_BACKEND=db` (redundant) |
| preview / development / local | `memory` | `RATE_LIMIT_BACKEND=db` to exercise durable path |
| production break-glass soft limiter | refused | only with `RATE_LIMIT_BACKEND=memory` **and** `RATE_LIMIT_ALLOW_MEMORY_IN_PRODUCTION=true` |

Related gates:

- `RATE_LIMIT_DISABLED=true` or `RATE_LIMIT_ENABLED=false` — turns limiting off
  (load tests / explicit local escape). Never set on Production.

## Fail policy by route class

| Class | Preset / bucket examples | Backend error |
| --- | --- | --- |
| Public mutations | `publicForm`, `publicBurst`, `publicSensitive`, `publicApi` | **Fail closed** (429 / action error) |
| Auth failures | `apiKeyFail` (`api:key-fail`) | **Fail closed** |
| Spend-bearing AI | `aiSpend` / support chat | **Fail closed** |
| Low-cost analytics | `publicTrack` (track, not-found sample) | **Fail open** (allow + log) |

## Trusted client IP

`clientIpFromRequest` / `clientIpFromHeaders` use the shared resolver in
`src/lib/client-address.ts`. Its behavior depends on the deployment boundary:

| Host | Address source | Operator requirement |
| --- | --- | --- |
| Vercel (`VERCEL=1`) | Only the single, platform-overwritten `x-vercel-forwarded-for` value | Let Vercel set `VERCEL`; do not set it on another host. `TRUSTED_PROXY_HOPS` is ignored. |
| Self-hosted behind proxies (`TRUSTED_PROXY_HOPS` greater than `0`) | The configured position counted from the right of `X-Forwarded-For`; every entry in that trusted suffix must be a valid address | Set the exact number of trusted proxies, make each append its socket peer (or make the public edge overwrite the incoming header), and prevent clients from reaching the origin by a shorter path. |
| Self-hosted without a proxy (`TRUSTED_PROXY_HOPS=0`, unset by default) | Only a transport-supplied socket address | Do not trust caller headers. Next.js App Router does not expose a socket, so these adapters resolve to `"unknown"`; use an isolated trusted proxy when distinct client limits are required. |

Invalid settings, malformed or missing platform values, and incomplete proxy
chains resolve to `"unknown"`; they never fall back to another header.
`x-real-ip`, `cf-connecting-ip`, `Forwarded`, and `true-client-ip` are ignored.
Production currently sits behind Vercel. Do not invent a second IP trust model
per route. Self-hosted operators must follow the complete nginx example and
origin-isolation requirements in [`docs/user/self-hosting.md`](../user/self-hosting.md#trusted-client-addresses-and-reverse-proxies).

`POST /api/public/bug-reports` (bucket `public:bug-report`, #2341) uses
preset `publicSensitive` (5 requests per 60 seconds, fail closed — stricter
than `publicBurst`). Unknown or blank client addresses share the conservative
`public:bug-report` limiter identity and pass through `checkRateLimitPreset`.
Valid reports that pass validation and BotID checks with an empty honeypot
remain usable and are stored until that endpoint quota is exhausted.
Exhaustion returns 429; 503 is reserved for limiter-backend or BotID failure.
An unknown or blank address alone does not cause 503, skip the limiter, or
prevent storage. This shared quota does not trust unconfigured proxy headers
or relax address validation or rate limits.

## Monitoring

Structured logs (JSON via `@/lib/logger`):

| Event | Level | Code |
| --- | --- | --- |
| Request denied by limit | warn | `RATE_LIMIT_REJECTED` |
| Durable store error | error | `RATE_LIMIT_BACKEND_ERROR` |
| Memory refused in production | error | `RATE_LIMIT_MEMORY_REFUSED` |

Limiter backend errors also attempt Sentry `captureException` when DSN is
configured. Sustained reject volume: filter Vercel/runtime logs on
`scope=rate-limit` + `RATE_LIMIT_REJECTED`.

> Sentry is only a real alert when `SENTRY_DSN` is set in the environment
> being monitored. It was **not** set in production during the #1257 outage,
> which is why a total 429 of every fail-closed endpoint ran silent for days.

### Readiness probe — `GET /api/health/rate-limit`

Public, auth-free, no-store. Exercises the real limiter against a synthetic
bucket and reports which backend answered:

```
200 {"ok":true,"status":"healthy","backend":"db"}
503 {"ok":false,"status":"degraded","backend":"db","error":"rate_limit_backend_error"}
```

Point the uptime monitor at this path, not just `/api/health` — `/api/health`
is deliberately DB-free and stays green while the limiter store is dead. A 503
here means every fail-closed endpoint (`/api/mcp`, `/api/subscribe`, contact,
support chat, scholarships, discount validation, …) is returning 429 to all
traffic.

Probe caveats, by design: the verdict is memoized for 10s with single-flight,
so a monitor can see a stale `healthy` for up to 10 seconds after a limiter
failure starts, and the memo is per serverless instance rather than global.
That is the deliberate trade for not letting an unauthenticated endpoint write
to the database once per request. Alert on two consecutive failures, not one.

### Key-format invariant (#1257)

The composite bucket key must never contain a NUL byte. Postgres cannot store
`0x00` in a UTF8 `text`/`varchar` value and rejects the bound parameter
outright, so a NUL separator makes **every** `dbHit()` throw — which the
fail-closed presets turn into a blanket 429. The in-memory `Map` backend
accepts NUL happily, so this class of bug is invisible outside production.

The id is therefore built as one of two **disjoint namespaces**:

| Form | Shape | When |
| --- | --- | --- |
| Readable | `r:` + bucket + U+001F + subject | Both parts storable, total ≤ 240 chars |
| Hashed | `h:` [+ bucket + U+001F] + SHA-256 of the length-prefixed tuple | Anything longer, or carrying a C0/C1 control, DEL, the separator, or an unpaired surrogate |

The readable form is injective by construction; the hashed form relies on
SHA-256 collision resistance, which is the standard assumption here, not a
proof of injectivity. Three rules preserve that separation — break any one and
a caller's counter can be charged to another:

1. **Never sanitize in place, and never truncate a digest.** Deleting a
   character or cutting the hash makes distinct inputs collide.
2. **Never drop the namespace tag.** Without it, a caller passing the literal
   subject `h:<digest>` produces exactly the id that another caller's long
   subject hashes to.
3. **Never default the subject on the way in.** `checkRateLimit` passes the
   caller's key through verbatim. Substituting `"unknown"` for an empty key
   would put an anonymous caller in the same bucket as one whose IP literally
   resolved to the string `"unknown"` — the IP helpers already return
   `"unknown"` explicitly when they cannot determine an address.

The digest hashes UTF-16LE bytes, not UTF-8, so distinct unpaired surrogates
do not both collapse to U+FFFD.

Covered by `tests/unit/rate-limit.test.ts` → `composite key (#1257)`.

## Schema

Additive model `RateLimitBucket` (`id`, `count`, `resetAt`, `updatedAt`).
Operational rows only — safe to prune where `resetAt < now()`. No product
foreign keys. Applied via migration
`prisma/migrations/20260727010000_rate_limit_bucket`.

## Coverage (shared module)

- Public server actions via `assertPublicActionRateLimit`
- Public API routes via `checkRateLimitPreset` / `checkRateLimit`
- API key auth failures (`src/lib/api-auth.ts`)
- Support chat AI (`src/app/api/support/chat/route.ts`)
- MCP principal traffic (`src/app/api/mcp/route.ts`)

Still domain-specific (intentionally separate):

- Event-access password gate (`event-access.ts`)
- Peer messaging daily caps (`message-safety.ts`)
- Webhooks (signature-verified; never 429)

## Verification

```bash
npx vitest run tests/unit/rate-limit.test.ts
# Optional: exercise durable path against a nonprod DB
RATE_LIMIT_BACKEND=db RATE_LIMIT_DISABLED=false npx vitest run tests/unit/rate-limit.test.ts
```
