# ConferenceOS developer API

**Audience:** integrators, agents, and engineers wiring against the HTTP surface.  
**Not for:** end-user product help — that lives in [`docs/user/`](../user/) and the
public `/help/*` guides (`GET /api/docs?guide=…`).

This is the single source of truth for **what HTTP endpoints exist** in
ConferenceOS. It is kept close to the code:

| Artifact | Role |
|---|---|
| [`src/lib/api-surface.ts`](../../src/lib/api-surface.ts) | Catalog of every `src/app/api/**/route.ts(x)` path, methods, auth, scopes |
| [`src/lib/openapi.ts`](../../src/lib/openapi.ts) | OpenAPI 3.1 builder from that catalog |
| `GET /api/docs?manifest=openapi` | Live OpenAPI JSON |
| `GET /api/docs?manifest=api` | Live inventory JSON (same catalog) |
| `GET /api/docs?manifest=mcp` | MCP tool registry (see [`MCP-RBAC.md`](../MCP-RBAC.md)) |
| `tests/unit/api-surface.test.ts` | Drift guard: catalog ↔ filesystem ↔ method exports |

Handlers under `src/app/api/**` remain authoritative for runtime behavior. If a
doc and a handler disagree, **the handler wins** — fix the catalog.

## Surfaces at a glance

| Surface | Base | Auth | Docs |
|---|---|---|---|
| **Versioned REST** | `/api/v1/*` | `Authorization: Bearer cos_…` + scopes | [v1.md](./v1.md) |
| **Webhooks** | `/api/webhooks/*` | Provider signatures | [webhooks.md](./webhooks.md) |
| **MCP** | `POST /api/mcp` | API key (`mcp` scope) or Clerk `mcpAdmin` | [MCP-RBAC.md](../MCP-RBAC.md) |
| **Public product** | `/api/public/*`, `/api/health`, `/api/status`, … | Mostly none / rate limits | [inventory.md](./inventory.md) |
| **Session / platform** | `/api/admin/*`, OAuth, Inngest, cron stubs | Clerk / CRON_SECRET / Inngest | [inventory.md](./inventory.md) |

Full path list: [inventory.md](./inventory.md).

## Verify the running commit on a self-hosted install

Supply `SOURCE_COMMIT` with the full 40-character hexadecimal Git commit of the
checkout used to build the app. Pass the same value to the server after restarting:

```bash
expected_commit="$(git rev-parse --verify 'HEAD^{commit}')"
SOURCE_COMMIT="$expected_commit" npm run build
SOURCE_COMMIT="$expected_commit" npm start
```

For a service manager or container, supply that fixed value in the restarted
server's environment. `SOURCE_COMMIT` is read at runtime; setting it only for the
build does not embed it in the artifact. Build from the intended clean checkout:
this value is operator-supplied metadata, not an attestation of the running files.
Do not use a branch name, abbreviated SHA, path, or `-dirty` suffix.

After restarting, in another terminal set `expected_commit` to the exact value
used for that build and verify the running server (replace the URL as needed):

```bash
curl -sS https://conference.example.org/api/status |
  jq -e --arg expected "$expected_commit" '.commitSha == $expected'
```

`GET /api/status` returns the full commit in `commitSha` and its first seven
characters in `version`, with `Cache-Control: no-store`. Site Admin → System
shows the same commit and short version. No branch, path, or dirty-state metadata
is added to the public payload. `VERCEL_GIT_COMMIT_SHA` takes precedence whenever
set; `SOURCE_COMMIT` is used only when it is unset. Both accept exactly 40 hex
characters (case preserved, no surrounding whitespace). If the selected value is
empty or invalid, `commitSha` is `null` and `version` falls back to
`npm_package_version`, or `null` if unavailable. An invalid Vercel value does not
fall through to `SOURCE_COMMIT`. Package version alone cannot verify an upgrade.

## Quick start (v1 REST)

1. Mint an API key in the organizer UI (or MCP `create_api_key`). Keys look like
   `cos_` + 48 hex characters (`src/lib/api-auth.ts`).
2. Call with the scope required by the operation:

```bash
curl -sS \
  -H "Authorization: Bearer cos_<your_key>" \
  "http://localhost:3111/api/v1/events?page=1&perPage=20"
```

3. Machine docs:

```bash
curl -sS "http://localhost:3111/api/docs?manifest=openapi" | head
curl -sS "http://localhost:3111/api/docs?manifest=api" | head
```

Local dev binds **port 3111** (`npm run dev`).

## Response envelope (most of `/api/v1`)

Success and error responses from `apiResponse` / `apiError` /
`validateApiKey` (`src/lib/api-auth.ts`):

```json
{
  "success": true,
  "data": {},
  "meta": { "page": 1, "perPage": 50, "total": 0, "hasMore": false },
  "error": null
}
```

```json
{
  "success": false,
  "data": null,
  "meta": { "code": "EVENT_NOT_FOUND" },
  "error": "Event not found"
}
```

**Exceptions (intentionally different shapes):**

- `GET/POST /api/v1/events/{slug}/checkin` — check-in legacy/batch payloads
  (`success` + `message` / batch `data.results`).
- `GET/POST /api/v1/events/{slug}/sessions/{id}/reviews` — public review API;
  **no API key**; `{ reviews, averageRating, count }` on GET.

## Auth & scopes

| Concept | Detail |
|---|---|
| Header | `Authorization: Bearer cos_<48 hex>` |
| Validation | bcrypt hash match on `ApiKey` rows with matching `keyPrefix` |
| Scopes | Exact string match on `ApiKey.scopes` (see [v1.md](./v1.md)) |
| Event scope | If `ApiKey.eventId` is set, only that event is visible/writable |
| Failures | 401 invalid/missing key; 403 missing scope or wrong event; 429 key-fail budget |
| Rate limit | Failed key attempts: `apiKeyFail` preset (`src/lib/rate-limit.ts`, #688) |

`API_SECRET_KEY` does not exist in any source file. Do not document one.

Scopes that exist on the type but **have no REST route yet** still appear on
minted keys for MCP / future work: `cfp:*`, `sessions:*` (beyond reviews),
`sponsors:*`, `comms:*`, `reports:read`. MCP tools cover much of that
functionality today — see [MCP-RBAC.md](../MCP-RBAC.md).

## Pagination (v1 list endpoints)

From `parsePagination()` in `src/lib/api-validation.ts`:

| Query | Default | Limits |
|---|---|---|
| `page` | `1` | min 1 |
| `perPage` | `50` | 1–100 |
| `sortBy` | `createdAt` | Prisma field name |
| `sortDir` | `desc` | `asc` \| `desc` |

## Errors

- **v1 machine errors:** string `error` + optional `meta.code` (e.g.
  `TICKET_SOLD_OUT`, `INVALID_REQUEST`).
- **Standardized product codes:** `src/lib/errors.ts` (`ERR_AUTH_001`,
  `ERR_PAY_003`, …) used by webhooks, profile, and other routes that call
  `errorResponse`. Operator notes: [`TROUBLESHOOTING.md`](../TROUBLESHOOTING.md).

## What does **not** exist

Older documentation claimed routes that were never shipped. The catalog
refuses them:

- `/api/v1/events/{slug}/sessions` (only `…/sessions/{id}/reviews` exists)
- `/api/v1/events/{slug}/cfp`
- `/api/v1/events/{slug}/sponsors`
- `/api/v1/events/{slug}/speakers`
- `/api/v1/events/{slug}/comms`
- `/api/v1/events/{slug}/reports`
- `/api/comms/schedule`, `/api/reports/daily`

See `NONEXISTENT_V1_PATHS` in `src/lib/api-surface.ts`.

## Separation from end-user help

| Concern | Location |
|---|---|
| Organizer / attendee / speaker how-to | `docs/user/*`, `/help/*` |
| Contextual field help | `GET /api/docs?feature=…` |
| Developer HTTP contract | **this tree**, OpenAPI, `api-surface.ts` |
| MCP agent tools | `docs/MCP-RBAC.md`, `GET /api/docs?manifest=mcp` |

## Keeping docs honest

When you add or remove a route under `src/app/api`:

1. Update `API_SURFACE` in `src/lib/api-surface.ts` (same PR).
2. Extend OpenAPI extras in `src/lib/openapi.ts` if the route is integrator-facing.
3. Run `npx vitest run tests/unit/api-surface.test.ts`.
4. Touch [v1.md](./v1.md) / [webhooks.md](./webhooks.md) / [inventory.md](./inventory.md) only when prose needs it — the inventory table can be regenerated from the catalog mentally or via `?manifest=api`.

## Related

- Issue #724 — comprehensive developer API documentation
- [`docs/runbooks/rate-limiting.md`](../runbooks/rate-limiting.md)
- [`docs/runbooks/offline-check-in.md`](../runbooks/offline-check-in.md)
- [`GETTING_STARTED.md`](../../GETTING_STARTED.md) — short pointer only; this tree is canonical
