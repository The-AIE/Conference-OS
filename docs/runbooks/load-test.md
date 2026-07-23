# Runbook: Event-day load test + status/uptime monitoring

Audience: operators and agents preparing for a live conference day (doors
open, keynote rush, schedule refresh storms). Implements the load half of
GitHub issue **#100** and documents a minimal uptime posture until the
public status page (**#10**) lands.

Related:

| Item | Role |
|---|---|
| #100 | Load-test the spike + stand up status/uptime monitoring (this runbook) |
| #10 | Public status page + external uptime monitor (product surface) |
| #90 | Neon PITR + restore drill (data recovery; not load) |
| `docs/testing-strategy.md` | Places load under `tests/load/**` with k6 |
| `docs/FEATURE-BACKLOG.md` B29 | 10k-attendee scale acceptance bar |

---

## 1. Safety rules (read first)

1. **Never spike Production.** Use local `next start`, a Vercel Preview, or
   another isolated nonproduction origin whose `DATABASE_URL` is **not** the
   Production Neon endpoint (`ep-noisy-wildflower-amb4t05z`).
2. **Default script is GET-only.** It does not create registrations, charge
   cards, or check people in. Optional check-in writes require explicit
   `CHECKIN_API_KEY` + `CHECKIN_QR` env vars and a nonproduction event.
3. **Do not seed or reset a shared nonproduction DB mid-test** without
   coordinating via `docs/active-work.md` — other agents use those fixtures.
4. Prefer a dedicated seed (`conferenceos-demo` via `npm run seed:demo`, or
   a Preview branch with known data) so 404 noise does not dominate metrics.

---

## 2. What we exercise (event-day hot paths)

| Path | Why it spikes |
|---|---|
| `GET /api/health` | External uptime monitors + deploy readiness |
| `GET /events/{slug}` | Landing / marketing rush |
| `GET /events/{slug}/register` | Ticket purchase / free registration queue |
| `GET /events/{slug}/schedule` | Agenda refresh during sessions |
| `GET /api/checkout` (no params → 400) | Confirms checkout route is up **without** Stripe side effects |
| `POST /api/v1/events/{slug}/checkin` | Door scan burst — **opt-in only** with API key |

Not yet automated here (follow-ups): broadcast fan-out, authenticated
attendee agenda mutations, Stripe Checkout Session creation with real
`registrationId` fixtures, offline check-in batch sync.

---

## 3. Install k6

k6 is **not** an npm dependency (keeps `package.json` free of a binary that
must run outside Node). Install once on the machine that drives the test:

```bash
# macOS
brew install k6

# verify
k6 version
```

Other platforms: https://k6.io/docs/get-started/installation/

---

## 4. Run the load test

### 4.1 Prepare a target

```bash
# Local production build (from a worktree or checkout)
npm run build
npm run start   # default http://127.0.0.1:3000

# Or use a Preview URL after a deploy of the branch under test
export BASE_URL=https://conference-os-….vercel.app
```

Ensure the event slug exists on that environment:

- Seeded fixture: `all-things-ai-2027` (main seed)
- Demo loader: `conferenceos-demo` (`npm run seed:demo` on **isolated** DB only)

### 4.2 Profiles

| `PROFILE` | Intent | Rough shape |
|---|---|---|
| `smoke` | CI / “is the script still valid?” | 1 VU, ~35s |
| `spike` (default) | Pre-event doors-open rehearsal | ramp to 100 VU |
| `peak` | Harder Preview stress | ramp to 250 VU |

Full 10k-attendee distributed load is **not** this single-agent script;
use k6 Cloud or multiple agents once smoke + spike are green. Thresholds
and path coverage still apply.

### 4.3 Commands

```bash
# Smoke against local
PROFILE=smoke k6 run tests/load/event-day-spike.js

# Default spike against local
k6 run tests/load/event-day-spike.js

# Spike a Preview with a known slug
BASE_URL=https://your-preview.vercel.app \
EVENT_SLUG=all-things-ai-2027 \
PROFILE=spike \
k6 run tests/load/event-day-spike.js

# Optional check-in write probe (nonproduction API key + test QR only)
BASE_URL=https://your-preview.vercel.app \
EVENT_SLUG=conferenceos-demo \
CHECKIN_API_KEY=cos_… \
CHECKIN_QR=reg_test_qr_… \
k6 run tests/load/event-day-spike.js
```

Environment variables:

| Var | Default | Notes |
|---|---|---|
| `BASE_URL` | `http://127.0.0.1:3000` | No trailing slash required |
| `EVENT_SLUG` | `all-things-ai-2027` | Public event slug |
| `PROFILE` | `spike` | `smoke` \| `spike` \| `peak` |
| `THINK_SECONDS` | `1` | Pause between iterations per VU |
| `CHECKIN_API_KEY` | _(empty)_ | Enables write probe when set with QR |
| `CHECKIN_QR` | _(empty)_ | Registration QR / code for check-in |

---

## 5. Interpreting results

### 5.1 Pass / fail thresholds (script defaults)

| Metric | Pass if |
|---|---|
| `http_req_failed` | rate &lt; 1% |
| `http_req_duration` | p95 &lt; 3s, p99 &lt; 8s |
| `health_duration` | p95 &lt; 500ms |
| `register_duration` / `schedule_duration` / `event_duration` | p95 &lt; 2.5s |
| `event_day_errors` | rate &lt; 1% |

k6 exits non-zero when any threshold fails.

### 5.2 How to read the summary

- **Green thresholds, flat latency:** environment can absorb the profiled
  concurrency. Still run again after material changes to register,
  schedule, checkout, or Prisma queries on those paths.
- **p95/p99 climb while error rate stays low:** capacity / cold-start /
  DB pool pressure. Check Neon connection counts, Vercel function duration
  and concurrency, and N+1 queries on schedule/register.
- **Error rate spikes with 5xx:** app or DB faults under load — inspect
  Vercel logs and Neon metrics for the same window; do not “fix” by
  loosening thresholds without a root cause.
- **Many 404 on event/register/schedule:** wrong `EVENT_SLUG` or empty
  Preview DB — fix data, not the app.
- **Health slow (&gt;500ms p95) or failing:** platform/edge issue; uptime
  monitors will page for this same signal.
- **Checkout probe not 400:** route regression or middleware intercept —
  investigate before event week.

### 5.3 Recording a run

Paste into the release / event-week checklist:

```text
Date (UTC):
BASE_URL:
EVENT_SLUG:
PROFILE:
k6 version:
http_req_failed:
http_req_duration p95 / p99:
register p95:
schedule p95:
health p95:
Result: PASS / FAIL
Notes / follow-ups:
```

---

## 6. Status / uptime monitoring (until #10 ships)

Issue **#10** owns the public status page product work. As of this
runbook there was **no open PR implementing #10**, so #100 only requires
an external monitor + operator procedure. When #10 merges, keep the
external probe; point the public page at the same `/api/health` signal.

### 6.1 What already exists in-app

| Endpoint | Auth | Behavior |
|---|---|---|
| `GET` / `HEAD` `/api/health` | Public | Cheap liveness JSON `{ ok, status }`; **no DB** (stays green if DB is degraded) |
| `/organizer/health` / deep probes | Specced (F-42 / schema-delta §AD) | Deeper service probes — use for operators, not public status |

Uptime monitors should hit **`/api/health`** from outside Vercel’s network
so a regional or DNS failure is visible.

### 6.2 Recommended external setup (Tier A)

Pick one SaaS (any is fine; Better Stack and UptimeRobot match the #10
writeup):

1. **Create an HTTP(S) monitor**
   - URL: `https://<production-host>/api/health`
   - Method: `GET` (or `HEAD`)
   - Expect: status `200`, optional body contains `"ok":true` or
     `"status":"healthy"`
   - Interval: **30–60s** normally; **15–30s** during event week
   - Regions: at least two (e.g. US East + US West or EU)

2. **Alerting**
   - Primary: staff group channel (SMS / Slack / email) already used for
     ops — wire the monitor’s webhook or native integration
   - Escalate on: 2+ consecutive failures, or &gt;1 minute downtime
   - Event week: lower the failure threshold and add a second on-call

3. **Public status (placeholder until #10)**
   - Use the vendor’s hosted status page (Better Stack / UptimeRobot
     public page) as a temporary `status.<domain>` or linked URL from
     the event site footer
   - Document the link in the day-of runbook and staff briefing
   - When #10 delivers an in-product page, replace the temporary URL

4. **Uptime target (document, do not invent SLA legal text)**
   - **Working target:** 99.9% monthly availability on the public app
     origin as measured by the external monitor of `/api/health`
   - This is an internal ops bar, not a contractual SLA, until product /
     legal say otherwise (Swoogo Enterprise markets 99.9% — see #10)

### 6.3 What not to do

- Do not scrape authenticated organizer pages for uptime.
- Do not treat `/api/health` alone as proof that Stripe, Twilio, or Neon
  are healthy — deep checks are separate (F-42).
- Do not load-test Production “to get a real number” the week of the
  event; use Preview + production **monitoring**, not production **load**.

---

## 7. Pre-event checklist

- [ ] `PROFILE=smoke` green against Preview of the release candidate
- [ ] `PROFILE=spike` green against the same Preview with the real event slug
- [ ] External `/api/health` monitor live with two regions + staff alerts
- [ ] Temporary or #10 public status URL shared with staff and sponsors
- [ ] Neon PITR / restore drill tracked under #90 (separate owner)
- [ ] Offline check-in path rehearsed (`docs/runbooks/offline-check-in.md`)

---

## 8. Ownership split

| Work | Owner issue | This PR |
|---|---|---|
| k6 scripts + how to run/interpret | #100 | Yes (`tests/load/**`, this runbook) |
| Public branded status page | #10 | Recommendation only |
| PITR + restore drill | #90 | Out of scope |
| Deep organizer health dashboard | F-42 / backlog | Out of scope |
