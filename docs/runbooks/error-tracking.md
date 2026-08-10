# Runbook: Production error tracking + alerting (Sentry)

**Issues:** [#589](https://github.com/mrhinkle/conference-os/issues/589),
[#96](https://github.com/mrhinkle/conference-os/issues/96)  
**Audience:** Mark / operators during event week  
**Related:** [uptime-status.md](./uptime-status.md), [mcp-monitoring.md](./mcp-monitoring.md), [production-setup.md](./production-setup.md)

ConferenceOS ships an **env-gated** [Sentry](https://sentry.io) integration via
`@sentry/nextjs`. Only `DATABASE_URL` is required to run the app. When
`SENTRY_DSN` is unset, init is a no-op: no events are sent, and app behavior
matches a build without Sentry.

**This runbook does not implement custom alert routes in the app.** Sentry’s
own Alert Rules (email / Slack / PagerDuty, etc.) cover paging. Wire those in
the Sentry UI after the DSN is live.

## 1. What Mark must provision

| Step | Action |
|---|---|
| 1 | Create a Sentry account (or use an existing org) at [sentry.io](https://sentry.io). |
| 2 | Create a project: platform **Next.js**, name e.g. `conference-os`. |
| 3 | Copy the project **DSN** (Client Keys / DSN). |
| 4 | In Vercel project **`conference-os-vercel`**, set env var **`SENTRY_DSN`** = that DSN for **Production** (and Preview if you want non-prod noise). Redeploy so server + client init pick it up. |
| 5 | (Optional) Source maps: set `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` in Vercel so `withSentryConfig` can upload maps. Not required for error capture. |
| 6 | (Optional) `SENTRY_TRACES_SAMPLE_RATE` — default is **0** (error capture only). Raise slightly (e.g. `0.01`) only if you want performance traces. |

### Env vars

| Variable | Required? | Notes |
|---|---|---|
| `SENTRY_DSN` | For capture | Primary gate. Absent → zero-op. |
| `NEXT_PUBLIC_SENTRY_DSN` | No | Same DSN; used if `SENTRY_DSN` is not inlined for the browser. `next.config` forwards `SENTRY_DSN` at build time when set. DSN is **public** (ingest-only). |
| `SENTRY_TRACES_SAMPLE_RATE` | No | `0`–`1`. Default `0`. |
| `SENTRY_AUTH_TOKEN` / `SENTRY_ORG` / `SENTRY_PROJECT` | No | Source-map upload only. Never expose the auth token to the client. |

**Never hardcode** DSNs, tokens, or org slugs in source.

## 2. How alerting is configured in Sentry (not in-app)

Do this in the Sentry project UI — not in ConferenceOS code:

1. Open **Alerts → Create Alert** (or **Issues → Alerts**).
2. Recommended starter rule for production:
   - **When:** A new issue is created, **or** an issue is seen more than **N** times in **5 minutes** (tune N to traffic).
   - **Filter:** `environment:production` (SDK sets `environment` from `NEXT_PUBLIC_APP_ENV` / `VERCEL_ENV` / `NODE_ENV`).
   - **Action:** Email Mark (and/or Slack workspace integration).
3. Connect Slack (or email) under **Settings → Integrations** in Sentry, then select that channel/address in the alert action.
4. Optionally add a high-urgency rule for `level:fatal` / unhandled errors only during event week.

There is **no** ConferenceOS `/api/alerts` or pager route for Sentry — by design.
Sentry owns delivery, rate limits, and mute windows.

## 3. Event-week on-call note

| Window | Expectation |
|---|---|
| **T-7 to T+1** (event week) | Sentry alert → email/Slack **must** reach a human who can open Vercel logs + Sentry issue. Prefer a dedicated Slack channel (`#event-ops` or similar) over a buried personal inbox. |
| **Day-of (keynotes / registration open)** | Treat new production issues as **page-now**: confirm `/api/health` + `/api/status` ([uptime-status.md](./uptime-status.md)), check Sentry fingerprint, roll back or hotfix if checkout/register/check-in is red. |
| **Quiet weeks** | Same alert rule is fine; mute Preview environments so non-prod noise does not page. |

Suggested ownership: **Mark** is primary on-call until a second operator is named.
Record a backup contact in the Slack channel topic for the event window.

## 4. Privacy / PII

SDK init opts out of automatic user identity and HTTP bodies:

- `sendDefaultPii: false`
- `dataCollection.userInfo: false`
- `dataCollection.httpBodies: []` (no request/response bodies)
- `beforeSend` strips `user.email`, `user.ip_address`, email-like usernames, and request `data` / `cookies` / `headers`

Sentry’s default sensitive-key scrubbing remains on. Do **not** call
`Sentry.setUser({ email })` from app code.

## 5. Verify after provisioning

1. Deploy with `SENTRY_DSN` set.
2. Trigger a test error in a non-prod project first (throw in a throwaway route or Sentry’s “Send test event”).
3. Confirm the event appears under **Issues** with the expected `environment`.
4. Confirm the alert rule fires to email/Slack.
5. Confirm a local/`SENTRY_DSN`-unset run still builds and serves with no Sentry traffic (`npm run build` without the env var).

## 6. Code map

| Path | Role |
|---|---|
| `src/lib/sentry/init.ts` | Env gate, options, PII scrub — unit tested |
| `src/lib/sentry/capture.ts` | Dynamic `captureException` (no-op without DSN) |
| `instrumentation.ts` | Server/edge register + `onRequestError` |
| `instrumentation-client.ts` | Browser init |
| `sentry.server.config.ts` / `sentry.edge.config.ts` | Runtime `Sentry.init` |
| `src/app/global-error.tsx` | Root App Router error boundary → Sentry |
| `next.config.ts` | `withSentryConfig` only when DSN present |

## 7. Out of scope

- In-app “Report a problem” / bug widget → issue #46 / existing `BugReporter`
- Custom webhook alert routes inside ConferenceOS
- Session Replay (not enabled; add later only with explicit PII masking review)
- PostHog product analytics (separate from this error path)
