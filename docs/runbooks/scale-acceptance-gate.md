# Runbook: 10k scale acceptance gate (B29 / #452)

Standing **pass/fail** criteria for the B29 scale bar (10k attendees / 200
sponsors / 300 speakers). This is the *acceptance layer* on top of the load
harness owned by **#100** — not a second load-test program.

| Item | Role |
|---|---|
| **#452** (this doc) | Thresholds, scenario matrix, release checklist entry, prerequisites |
| **#100** / `tests/load/event-day-spike.js` | k6 harness + how to run/interpret (`docs/runbooks/load-test.md`) |
| **#10** | Public branded status page |
| **#70** EPIC | Parent scale bar: indexes (#449), pagination (#450), job queue (#451), this gate (#452) |

**Explicit ownership split (do not blur):**

- **Day-of 9am spike rehearsal + external uptime monitors** → remain **#100**.
- **Public status page** → remains **#10**.
- **This gate** → defines *what must pass* before a major release claims B29, and
  maps every required path onto the **#100** harness (extend that harness when a
  path is missing — never fork a parallel suite).

Machine-readable thresholds live in
`tests/load/scale-acceptance.thresholds.json` (criteria only; the k6 script under
#100 owns execution).

---

## 1. When this gate runs

| Trigger | Required? |
|---|---|
| Major release cut (`main` → `release`, minor/major semver) | **Yes** — record evidence before tagging |
| Pre-event freeze (week of live conference) | **Yes** — against Preview of the RC |
| Ordinary feature PR | No (unit/e2e/CI only) |
| Hotfix during a live event | No full matrix; smoke only if the change touches hot paths |

Evidence: k6 summary (or CI artifact) showing green thresholds for the required
scenarios below, plus notes for any scenario still marked **harness gap** (must
not ship as “B29 met” until gaps are closed or explicitly waived by Mark).

Safety rules for *running* load are **#100**’s runbook: never Production; prefer
Preview or isolated nonprod; default GET-only.

---

## 2. Pass thresholds (scale bar)

These are the **B29 acceptance numbers**. Profile `spike` (and, when available,
distributed `peak` / multi-agent 10k) must meet them on a nonproduction target
with a realistic seeded event. Values align with #100’s script defaults where
paths already exist; paths not yet in the harness still have written criteria so
extensions know the bar.

### 2.1 Global (every scenario)

| Signal | Pass if | Notes |
|---|---|---|
| Error rate (`http_req_failed` / scenario error rate) | **&lt; 1%** | Network failures and unexpected status codes count |
| Overall request latency | **p95 &lt; 3s**, **p99 &lt; 8s** | Wall-clock client-observed |
| Saturation — origin 5xx spike | **no sustained 5xx rate ≥ 1%** over any 30s window | Treat as fail even if average error rate squeaks under 1% |
| Saturation — latency cliff | **p95 must not double** when load steps up within a profile stage | Cliff = capacity cliff, not “green average” |
| Saturation — DB / pool | No cascade of connection errors / Prisma pool timeouts in app logs during the run | Operator check; not yet a k6 metric |
| Saturation — queue depth (fan-out) | Enqueued work drains without unbounded growth during the run | Applies to broadcast / job-queue scenarios |

### 2.2 Path-specific

| Path | What “good” means at 10k scale | Latency | Error rate | Saturation signals |
|---|---|---|---|---|
| **Registration / checkout** | Ticket page and checkout *validation* stay responsive under doors-open concurrency. Full Stripe session creation under load is **out of band** (cost + side effects) until fixtures exist. | Page: **p95 &lt; 2.5s**. Checkout probe (no payment): **p95 &lt; 1.5s**. | **&lt; 1%** unexpected statuses | Inventory/capacity races must not produce mass 5xx; last-spot atomicity is a correctness sibling (B29), not waived by latency green |
| **Schedule + personal agenda reads** | Published schedule and (when authenticated fixtures exist) personal agenda reads stay snappy for concurrent refresh storms. | Schedule: **p95 &lt; 2.5s**. Personal agenda (when harnessed): **p95 &lt; 2.5s**. | **&lt; 1%** | N+1 / full-table loads show up as p95 cliff or rising error rate as VUs grow |
| **Check-in (QR) under concurrent scanners** | Indexed QR lookup + check-in write path survives hundreds of scans in minutes. | Lookup/write: **p95 &lt; 1.5s** under concurrent scanners | **&lt; 1%** hard failures (duplicate 409 may be expected idempotency — document allowed statuses) | Scanner burst must not lock the registrations table or exhaust the pool |
| **Broadcast enqueue + chunked send** | Organizer “send” returns after **enqueue**; chunked workers process the audience without timing out a single serverless invocation. **Full provider delivery at 10k is not required in-load** (cost-prohibitive). | Enqueue API: **p95 &lt; 2s**. First chunk worker start: **&lt; 30s** after enqueue under test load. | Enqueue **&lt; 1%** fail; worker retries must be idempotent | Queue depth grows then drains; no single request sends 10k provider API calls inline |

### 2.3 Broadcast mock / boundary (cost)

For acceptance runs:

1. **In scope:** POST (or equivalent) that creates a broadcast job / enqueues
   recipients; worker path that **chunks** and marks progress (mock provider
   OK — e.g. dry-run or test-mode Resend/Twilio that does not bill).
2. **Out of scope for automated load:** delivering 10k real SMS/email messages
   to live providers on every major release.
3. **Document in the run evidence:** which mock/boundary was used
   (`PROVIDER_DRY_RUN`, test keys, or “enqueue-only”). Claiming B29 without
   stating the boundary is incomplete.

If the product has no dry-run yet, the harness extension under #100 should add a
**mock transport** or env flag rather than a second suite.

---

## 3. Scenario matrix → #100 harness

Map every B29 path to the **single** harness (`tests/load/**` from #100). Extend
that harness when a cell is “gap”; do not open a parallel `tests/load-10k/` tree.

| Scenario ID | B29 path | #100 harness coverage (PR #473 / `event-day-spike.js`) | How to run (once #100 merged) | Gap / extension owner |
|---|---|---|---|---|
| `S-health` | Health / readiness (supporting) | **Yes** — `GET /api/health`, trend `health_duration` | `PROFILE=spike k6 run tests/load/event-day-spike.js` | — |
| `S-landing` | Event landing rush | **Yes** — `GET /events/{slug}` | same | — |
| `S-register` | Registration page | **Yes** — `GET /events/{slug}/register`, trend `register_duration` | same | Write-path registration / inventory under load = future #100 extension (fixtures required) |
| `S-checkout-probe` | Checkout route up (no Stripe side effects) | **Yes** — `GET /api/checkout` expecting 400 | same | Real Checkout Session creation remains out of scope until nonprod fixtures |
| `S-schedule` | Schedule reads | **Yes** — `GET /events/{slug}/schedule`, trend `schedule_duration` | same | — |
| `S-agenda` | Personal agenda reads | **Gap** — not in default script | Extend #100 with authenticated/fixture agenda GET | #100 follow-up (do not fork) |
| `S-checkin` | QR check-in concurrent scanners | **Partial** — opt-in `POST .../checkin` when `CHECKIN_API_KEY` + `CHECKIN_QR` set; no dedicated p95 threshold yet | same env flags on #100 script | #100: dedicated `checkin_duration` trend + multi-QR fixture set for concurrent scanners |
| `S-broadcast` | Broadcast enqueue + chunked send | **Gap** — runbook explicitly lists fan-out as not yet automated | Extend #100 with enqueue + mock-provider worker scenario | #100 + #451 (job queue) coordination |

**Pass rule for a major release claiming B29:**

1. All **Yes** scenarios green at `PROFILE=spike` (or higher) against Preview/RC.
2. **Partial** scenarios: run with opt-in flags **or** file a dated waiver with
   residual risk (scanner path not proven).
3. **Gap** scenarios: either closed by a #100 extension PR **or** blocked —
   B29 is not fully met. Prerequisites in §4 must also be landed.

Full 10k distributed VUs are **not** required from a single laptop agent;
#100 documents k6 Cloud / multi-agent as the scale-out path. Thresholds and
path coverage still apply at that scale.

---

## 4. Prerequisites (sibling #70 work)

The gate can only **pass honestly** after these land. Running green k6 against a
stack that still full-table-scans or sends broadcasts inline is a false positive.

| Sibling | Issue | Why the gate depends on it |
|---|---|---|
| DB indexes + hot-path query hardening | **#449** | Without indexes on Registration / Session / agenda / broadcast recipients, p95 will cliff at real concurrency |
| Server-side pagination on list views | **#450** | 10k-row client payloads break schedule, directory, and admin lists under load |
| Durable job queue for fan-out + heavy work | **#451** | Broadcast and bulk email/SMS cannot meet §2.2 without chunked, resumable workers |

Parent EPIC: **#70**. Backlog text: **B29** in `docs/FEATURE-BACKLOG.md`.

Order of operations for agents:

1. Land #449 / #450 / #451 (or confirm already on the release candidate).
2. Keep #100 harness green; extend for gaps in §3.
3. Run this acceptance matrix; attach evidence to the release checklist.

---

## 5. Release / security–QA checklist entry

Before cutting a **major** release (or pre-event freeze), complete:

- [ ] Prerequisites #449, #450, #451 merged (or explicitly N/A with Mark’s sign-off).
- [ ] `PROFILE=smoke` green on Preview of the release candidate (#100 harness).
- [ ] `PROFILE=spike` green for scenarios `S-health` … `S-schedule` (and
      `S-checkout-probe`) with thresholds in §2 / `tests/load/scale-acceptance.thresholds.json`.
- [ ] `S-checkin` exercised with nonprod API key + fixture QRs **or** waived in writing.
- [ ] `S-broadcast` / `S-agenda` either harnessed under #100 or tracked as open
      B29 gaps (do not claim “10k ready” if still open).
- [ ] Broadcast evidence states mock/boundary (§2.3).
- [ ] Day-of spike rehearsal + external `/api/health` monitors still tracked under
      **#100** (not re-owned here).
- [ ] Public status page tracked under **#10** (not re-owned here).
- [ ] Evidence link (CI run, gist, or ops note) attached to the release issue /
      GitHub Release notes.

Also listed in:

- `docs/RELEASING.md` — “Scale acceptance gate (major releases)”
- `docs/SECURITY-CHECKLIST.md` — scale bar pointer (QA adjacency)
- `docs/testing-strategy.md` — load layer gate column

---

## 6. Config pointer

| File | Purpose |
|---|---|
| `tests/load/scale-acceptance.thresholds.json` | Canonical numeric thresholds + scenario IDs for agents and future k6 import |
| `tests/load/event-day-spike.js` | Execution (#100) — keep thresholds consistent with this gate when editing |
| `docs/runbooks/load-test.md` | Operator how-to (#100) |

When #100 changes script defaults, update the JSON **and** §2 in the same PR
(or a follow-up under #452 maintenance) so docs and harness never disagree.

---

## 7. Out of scope (reaffirmed)

- Implementing indexes, pagination, or job queue (siblings under #70).
- Building the public status page (#10).
- Replacing or re-filing day-of spike work already in #100 / PR #473.
- A second load-test framework or duplicate k6 entrypoint.
