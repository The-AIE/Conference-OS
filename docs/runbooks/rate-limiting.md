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

Resolution order in `clientIpFromRequest` / `clientIpFromHeaders`:

1. `x-vercel-forwarded-for` (platform-set on Vercel)
2. Left-most hop of `x-forwarded-for`
3. `x-real-ip`
4. `"unknown"`

Production sits behind Vercel; do not invent a second IP trust model per route.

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
