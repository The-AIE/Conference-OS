# Runbook: Public status page + uptime monitoring

**Issue:** [#10](https://github.com/The-AIE/conference-os/issues/10)  
**Audience:** operators and on-call during event week  
**Related:** [load-test.md](./load-test.md) (§6 external monitors), [error-tracking.md](./error-tracking.md), [mcp-monitoring.md](./mcp-monitoring.md) (authenticated `/api/mcp` synthetic probe — not part of public `/status`), F-42 deep organizer health (backlog)

This runbook documents the in-product status surface shipped for #10 and the
Tier A external uptime posture. It is an **internal ops bar**, not a
contractual SLA.

## 1. Uptime target

| Target | Scope | Measurement |
|---|---|---|
| **99.9%** monthly availability | Public app origin | External multi-region monitor of `GET /api/health` |

- 99.9% ≈ **43 minutes** of downtime per 30-day month.
- Aligns with the Swoogo Enterprise marketing figure cited in #10; product /
  legal must bless any customer-facing SLA wording before it is published as a
  guarantee.
- Deeper service health (Stripe, Twilio, Neon edge cases) is **not** fully
  represented by liveness alone — use `/api/status` and (when shipped) organizer
  deep health for diagnosis.

## 2. Endpoints

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET` / `HEAD` `/api/health` | Public | Cheap **liveness** JSON `{ ok, status }`. **No DB.** Prefer for external uptime monitors so a DB blip does not page as “site down” when the edge still serves static/ISR. |
| `GET` / `HEAD` `/api/status` | Public | **Readiness** JSON: app, live DB probe, DomainEvent job heartbeat, configured-or-not for Clerk / Stripe / Resend / Twilio. Returns **503** only when overall status is `outage` (today: database unreachable). |
| `/status` | Public HTML | Branded status page for attendees and sponsors (“is it us or them?”). Renders the same report as `/api/status`. |

Both API routes send `Cache-Control: no-store`.

### 2.1 Readiness component IDs

| `id` | Check type | Source |
|---|---|---|
| `app` | Process | Always operational if the handler runs |
| `database` | Live | `SELECT 1` via Prisma |
| `jobs` | Live + config | Latest `DomainEvent` with `name = "app.health.heartbeat"` (written hourly by Inngest `app-health-heartbeat`). Stale/missing → `degraded` or `not_configured` if Inngest env is absent |
| `auth` | Config | Clerk publishable + secret keys present |
| `payments` | Config | Stripe secret + publishable keys present |
| `email` | Config | `RESEND_API_KEY` present |
| `sms` | Config (optional) | Twilio SID + token + sender; does not force overall degradation alone |

Public JSON never includes secrets, vendor error bodies, queue depths, or
PII.

### 2.2 Overall status

| `status` | HTTP on `/api/status` | Meaning |
|---|---|---|
| `operational` | 200 | Required components healthy / configured |
| `degraded` | 200 | Partial issue (stale heartbeat, missing required config, etc.) |
| `outage` | 503 | Platform unusable for the probe set (database down) |

## 3. DomainEvent heartbeat

The hourly Inngest function `app-health-heartbeat` (`src/inngest/functions.ts`)
writes:

```ts
prisma.domainEvent.create({
  data: {
    name: "app.health.heartbeat",
    payload: { source: "inngest", at: ... },
    actorType: "SYSTEM",
    dispatchedAt: new Date(),
  },
});
```

`/api/status` treats a heartbeat younger than **90 minutes** as operational and
older than that as degraded (no outage for stale jobs alone — Inngest may be
paused or not yet registered).

**Operator checks if jobs show degraded:**

1. Confirm `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`, and `INNGEST_APP_ID` on the deployment.
2. Confirm the Inngest dashboard has the production `/api/inngest` serve URL.
3. Confirm `DomainEvent` rows with `name = 'app.health.heartbeat'` are still
   accumulating (SQL or Prisma Studio against the **correct** env DB).
4. Do **not** invent a new heartbeat table — extend this signal or F-42 deep
   health instead.

## 4. External uptime monitor (Tier A)

Pick one SaaS (Better Stack, UptimeRobot, or equivalent):

1. **Primary monitor (required)**
   - URL: `https://<production-host>/api/health`
   - Method: `GET` or `HEAD`
   - Expect: HTTP `200`, optional body contains `"ok":true` or
     `"status":"healthy"`
   - Interval: **30–60s** normally; **15–30s** during event week
   - Regions: at least two (e.g. US East + US West or EU)

2. **Optional secondary monitor**
   - URL: `https://<production-host>/api/status`
   - Expect: HTTP `200` (treat `503` as incident)
   - Interval: **1–5 minutes** (heavier than liveness; hits the DB)
   - Use for readiness visibility, not as the sole page for edge-only outages

3. **Alerting**
   - Primary: staff group channel already used for ops (SMS / Slack / email)
   - Escalate on: 2+ consecutive failures, or &gt;1 minute downtime on the
     primary monitor
   - Event week: lower the failure threshold and add a second on-call

4. **Public URL**
   - In-product: `https://<production-host>/status`
   - Optional vanity: `status.<domain>` → reverse-proxy or redirect to `/status`
   - Share the URL in staff briefings and sponsor day-of packets

## 5. Event-week escalation

When the external monitor fires:

1. Open `/status` and `/api/status` from a network **outside** Vercel.
2. If liveness (`/api/health`) is down → platform/edge/DNS; check Vercel status
   and project deployments.
3. If liveness is up but readiness shows database outage → Neon status +
   `DATABASE_URL` scope (Production vs nonprod). See [DEPLOYMENT.md](../DEPLOYMENT.md).
4. If only `jobs` is degraded → Inngest dashboard + heartbeat rows (section 3).
5. Notify staff on the group-text / Slack rails (F-33 / existing ops channel).
   Do not invent a second paging product in this runbook.
6. After recovery: confirm green on both endpoints, note duration for the
   monthly uptime review.

## 6. What not to do

- Do not scrape authenticated organizer pages for uptime.
- Do not treat `/api/health` alone as proof that Stripe, Twilio, or Neon are
  fully healthy.
- Do not load-test Production the week of the event (see load-test runbook).
- Do not add schema or a new “StatusIncident” model for #10 — history and
  incidents can live in the external monitor until product asks for in-app
  incident history.
- Do not put Production `DATABASE_URL` into Preview/Development scopes.

## 7. Pre-event checklist

- [ ] External `/api/health` monitor live with two regions + staff alerts
- [ ] Optional `/api/status` secondary monitor (lower frequency)
- [ ] `/status` reachable on production and linked from staff docs
- [ ] Inngest heartbeat visible in the last hour on Production
- [ ] Day-of on-call roster and escalation path confirmed
- [ ] Load-test / spike rehearsal tracked under #100
- [ ] Neon PITR / restore drill tracked under #90

## 8. Ownership

| Work | Owner |
|---|---|
| Public `/status` + `/api/status` + this runbook | #10 (this document) |
| k6 load scripts + event-day spike procedure | #100 / [load-test.md](./load-test.md) |
| Deep organizer health dashboard (`/organizer/health`, live vendor probes) | F-42 / backlog |
| Staff group-text rails for paging | F-33 / messaging suite |
