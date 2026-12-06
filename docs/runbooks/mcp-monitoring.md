# Runbook: MCP synthetic monitoring + alerting

**Issues:** #1265,
#1264,
#1257  
**Audience:** Mark / operators during event week  
**Related:** [error-tracking.md](./error-tracking.md), [uptime-status.md](./uptime-status.md),
[production-setup.md](./production-setup.md), [docs/MCP-RBAC.md](../MCP-RBAC.md)

`/api/mcp` is customer-facing (documented at `/organizer/admin/mcp-access`,
connected via `claude mcp add`). A total outage (#1257: rate-limiter fail-closed
→ every request 429) went unnoticed until someone tried the endpoint by hand.
This runbook covers the **authenticated synthetic probe** shipped for #1265
item 1, how to provision it, and what is **not** covered yet (item 2: sustained
429-rate alerting).

**This runbook does not implement custom alert routes in the app.** Sentry Alert
Rules (and Inngest’s own failed-run UI) own paging. Wire those in the Sentry /
Inngest UIs after the env vars below are live — not in ConferenceOS code.

## 1. What the synthetic check does

| Piece | Behavior |
|---|---|
| Pure function | `runMcpSyntheticCheck` in `src/lib/mcp-synthetic-check.ts` |
| Cron | Inngest function `mcp-synthetic-check`, every **5 minutes** (`*/5 * * * *`), **`retries: 0`** |
| Target | Self-referential: `resolveMcpSyntheticCheckOrigin()` + `POST /api/mcp`. Prefers **`VERCEL_URL`** (this deployment) so each Vercel deploy checks **itself** — not `resolvePublicAppOrigin` (that helper prefers production for SEO/canonical URLs) |
| Request | JSON-RPC 2.0 `tools/list` with `Authorization: Bearer <cos_… key>` |
| Success | HTTP **exactly 200** (not other 2xx), JSON-RPC 2.0 body whose `id` echoes the request (`mcp-synthetic-check`), non-empty `result.tools` |
| Failure | Non-200, malformed JSON-RPC (including missing/mismatched `id`), JSON-RPC `error`, empty `tools[]`, or network error → throws |
| Not configured | `MCP_SYNTHETIC_CHECK_API_KEY` unset/blank → returns `{ skipped: true, reason: "not_configured" }`, **no throw, no fetch** |

On failure the Inngest wrapper maps to `ERR_JOB_001` with message
**`MCP synthetic check failed`**, calls `jobLog.appError`, and rethrows so the
Inngest run is marked **failed** (same pattern as `src/inngest/link-check.ts`).
With **`retries: 0`**, a failed probe is terminal on the first attempt — no
retry backoff delays the failure signal past the next 5-minute tick.

**Out of scope for this probe (by design):**

- Public `/status` page and `/api/status` — not modified; exposing MCP health
  there is a product-visibility call.
- Sustained 429-rate aggregation — see §5 (deferred item 2).
- Item 3 of #1265 (`backendError` metric / logs) — done in #1264; no further work.

## 2. What Mark must provision

| Step | Action |
|---|---|
| 1 | Ensure Inngest is live on the deployment (`INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`, `INNGEST_APP_ID`, app URL registered) so the `mcp-synthetic-check` cron actually runs. See [uptime-status.md](./uptime-status.md) §3 and [production-setup.md](./production-setup.md). |
| 2 | Mint a dedicated `cos_…` API key for the synthetic check only (do not reuse a human or agent key). See **Minting the key** below. |
| 3 | Set Vercel env **`MCP_SYNTHETIC_CHECK_API_KEY`** = that raw token (Production at minimum). Redeploy so the serverless functions pick it up. |
| 4 | (Recommended) Repeat step 2–3 **per served Vercel project** that should self-check: install-map project `conference-os-vercel` for the shop-window demo, independent install-map project `conference-os-ata`, and any other operator-confirmed pinned install. Authorized operators obtain each served origin from its hosting project. The `conference-os-demo` map key is historical/operator-only and is not a current served-demo target. Each deployment resolves its own public origin and hits its own `/api/mcp`. |
| 5 | (Recommended) Wire Sentry / Inngest alerts per §3–4 so a failed run pages a human. |

### Env vars

| Variable | Required? | Notes |
|---|---|---|
| `MCP_SYNTHETIC_CHECK_API_KEY` | For the probe to run | Raw `cos_…` token. Absent → cron is a silent no-op every 5 minutes. **Never commit** the value; never log it. |
| `VERCEL_URL` / `NEXT_PUBLIC_APP_URL` (fallbacks) | Auto on Vercel | Probe origin via `resolveMcpSyntheticCheckOrigin`: **`VERCEL_URL` first** (current deploy), then `NEXT_PUBLIC_APP_URL`, then `VERCEL_PROJECT_PRODUCTION_URL`, then localhost. |
| `SENTRY_DSN` | For Sentry capture paths elsewhere | See [error-tracking.md](./error-tracking.md). Job failures today primarily surface in **Inngest + structured logs** — see §3. |
| `INNGEST_EVENT_KEY` / `INNGEST_SIGNING_KEY` | For the cron to run | Without Inngest, the check never executes. |
| `INNGEST_APP_ID` | Per Vercel project | Blank defaults to `conference-os` (`src/inngest/client.ts`). Set a distinct id on every other project. |

**Never hardcode** API keys, DSNs, or org slugs in source.

### Minting the key

There is **no** dedicated organizer HTML form for minting ConferenceOS API keys
today. The shared helper is `mintApiKey()` in `src/lib/api-keys.ts`. The live
product surface is the MCP tool **`create_api_key`** (system tier — only a
`cos_admin` **API key** can call it). Documented in `docs/MCP-RBAC.md` § Minting keys.

Minimal path for this probe:

1. Using an existing `cos_admin` key (bootstrap / emergency), call `create_api_key`:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "create_api_key",
    "arguments": {
      "name": "mcp-synthetic-check (production)",
      "mcpRole": "cos_admin"
    }
  }
}
```

2. Copy the returned token **once** into Vercel as `MCP_SYNTHETIC_CHECK_API_KEY`.
3. Prefer a dedicated key named for this check so revocation is obvious. Role:
   - **`cos_admin` system-wide** is simplest (no `eventId`).
   - Any role with the **`mcp`** scope is enough for `tools/list`; do not grant
     this key to agents or humans. Optional: pin a `speaker_admin` key to one
     event if you want least-privilege tooling later — still sufficient for list.
4. Store the token only in Vercel env (or your secret store). The DB holds bcrypt
   hash + prefix only.

`/organizer/admin/mcp-access` is for **Clerk `mcpAdmin` human toggles**, not
machine API key minting. Do not confuse the two.

## 3. How failures surface (read this before wiring alerts)

Traced against current code (do not assume log lines auto-forward to Sentry):

| Layer | What happens on check failure |
|---|---|
| Pure check | Throws a plain `Error` with a stable message prefix (`MCP synthetic check …`). |
| Inngest wrapper | Maps to `AppError` `ERR_JOB_001`, message **`MCP synthetic check failed`**, `jobLog.appError(...)`, rethrows. |
| `jobLog.appError` / `logError` | Structured **console** JSON only (`src/lib/logger.ts`). **Does not** call `captureException`. |
| Inngest | Run for function id **`mcp-synthetic-check`** is **failed** in the Inngest dashboard (always, when the step throws). |
| Sentry | **Not automatically invoked** on this path today (same as other cron jobs that only use `jobLog.appError`). Sentry **is** used elsewhere when code calls `captureException` (e.g. rate-limit backend errors in `src/lib/rate-limit.ts`) or when Next `onRequestError` fires. |

So “pages within minutes” depends on you wiring at least one of:

1. **Inngest** failure alerts / notifications for function `mcp-synthetic-check` (primary, always has the failed run).
2. **Sentry** alert on issues that *do* arrive if you later add `captureException` to job failure paths, or if you ship Vercel logs → Sentry and match the log message / `ERR_JOB_001`.
3. **Vercel** log alerts grepping `MCP synthetic check failed` / `functionId":"mcp-synthetic-check"` (if enabled on the plan).

## 4. How alerting is configured (Sentry UI / Inngest UI — not in-app)

Do this in the product UIs — not in ConferenceOS code:

### 4.1 Inngest (recommended first)

1. Open the Inngest app that serves Production.
2. Confirm function **`mcp-synthetic-check`** is registered and runs on `*/5 * * * *`.
3. Configure a failure notification (email / Slack per your Inngest plan) for that
   function, or for all function failures during event week.
4. On alert: open the failed run → step error message → check Vercel logs for the
   same window → hit `POST /api/mcp` manually with a known-good key if needed.

### 4.2 Sentry (when DSN is set — see error-tracking.md)

Once `SENTRY_DSN` is set per [error-tracking.md](./error-tracking.md):

1. Open **Alerts → Create Alert**.
2. Recommended rule **if** events for this failure land in Sentry (see §3 gap):
   - **When:** A new issue is created, **or** an issue is seen more than **1** time
     in **10 minutes**.
   - **Filter:** `environment:production` and message / title contains
     **`MCP synthetic check failed`** (or `ERR_JOB_001` + that message if tagged).
   - **Action:** Email Mark and/or Slack `#event-ops`.
3. Connect Slack under **Settings → Integrations**, then select that channel.
4. If no Sentry issues appear after a deliberate failure (revoke the key, wait
   for one cron tick), do **not** assume this path is covered — use Inngest (§4.1)
   until job failures explicitly call `captureException` (follow-up ticket).

There is **no** ConferenceOS `/api/alerts` or pager route for Sentry — by design.
Sentry owns delivery, rate limits, and mute windows.

## 5. Deferred: alert on sustained 429 rate (#1265 item 2)

**Not implemented in this change.** Building a 429-rate aggregator would mean new
metrics infrastructure (no Datadog / Checkly / custom metrics store in this repo).
Only Sentry + structured logs exist.

### Honest coverage check

| Signal | Captured to Sentry today? | Notes |
|---|---|---|
| Rate-limit **backend error** (Redis/Upstash down, etc.) | **Yes** | `checkRateLimit` failure path calls `captureException` + `logError('rate_limit_backend_error', …)` and on fail-open `logWarn('rate limiter backend failure — failing open', …)` (#1264). |
| Normal **over-limit 429** (`allowed: false`, not backend error) | **No** | Success path of denial only `logWarn('rate_limit_rejected', …)` — no `captureException`. A pure “agent hammered the API” spike does **not** create Sentry issues by itself. |
| Synthetic check HTTP 429 response | Indirect | Check **throws** → Inngest failed run + structured job log; still no automatic Sentry unless §3/§4 path is wired. |

### Recommended follow-up (operator decision, not silent code)

Pick one and open a ticket:

1. **Sentry log / issue rule** on `rate_limit_backend_error` / fail-open warn
   (already useful for the #1257 class of outage).
2. **Vercel Analytics / log drain** threshold on HTTP 429 for path `/api/mcp`
   (if available on the plan).
3. **Product decision:** add request-level metrics (OpenTelemetry, etc.) — only
   with explicit scope; do not invent an in-app aggregator without Mark’s OK.

Until then, the synthetic `tools/list` probe is the automated detection for
**total** MCP outage (including a fail-closed 429 wall that rejects the probe).

## 6. Event-week on-call note

| Window | Expectation |
|---|---|
| **T-7 to T+1** | Inngest / Sentry alert for `mcp-synthetic-check` must reach a human. Prefer Slack over a buried inbox. |
| **Day-of** | Treat repeated synthetic failures as **page-now**: confirm `/api/health` + `/api/status`, then curl `POST /api/mcp` with a spare cos_ key; check rate-limit backend errors (#1264 logs) vs auth misconfig. |
| **Quiet weeks** | Keep the 5-minute cron; mute non-prod if Preview keys are set. |

## 7. Verify after provisioning

1. Deploy with `MCP_SYNTHETIC_CHECK_API_KEY` set on Production.
2. In Inngest, wait for one successful `mcp-synthetic-check` run (or invoke
   manually if the dashboard allows). Result should show `ok: true`, `toolCount > 0`.
3. Temporarily set a wrong key (or revoke the key) → the **next 5-minute run
   fails immediately** (no Inngest retries on this function). Confirm the run
   is marked failed and your alert fires.
4. Restore the good key; confirm recovery on the following run.
5. Confirm a deploy **without** the env var still succeeds and the cron step
   returns `skipped: true` / `not_configured` with no error noise.

## 8. Code map

| Path | Role |
|---|---|
| `src/lib/mcp-synthetic-check.ts` | Pure probe — env gate, fetch, success/failure rules (unit tested) |
| `src/inngest/mcp-synthetic-check.ts` | Cron wrapper — ERR_JOB_001 map / log / rethrow |
| `src/inngest/functions.ts` | Registers `mcpSyntheticCheck` in the exported `functions` array |
| `src/app/api/mcp/route.ts` | Live MCP endpoint under test (do not change for monitoring alone) |
| `src/lib/rate-limit.ts` | #1264 backendError logging + Sentry on limiter outage |
| `tests/unit/mcp-synthetic-check.test.ts` | Unit coverage for the pure function |

## 9. Out of scope

- Public status page component for MCP (# product decision)
- 429-rate aggregation pipeline (#1265 item 2 — deferred, §5)
- New error codes beyond reusing `ERR_JOB_001`
- Schema / DomainEvent persistence of check results (Inngest + logs are the record)
