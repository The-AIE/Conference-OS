---
title: "Scale Bar — 10k Attendee Acceptance Criteria (B29)"
nav_order: 20
---

# Scale Bar (B29) — Standing Non-Functional Gate

The **10k scale bar** (formerly backlog B29 / EPIC #70) is a standing acceptance criterion for major releases and pre-event freezes. It is not a one-time feature; it is measured against the product every time we claim "production-ready for 10,000 attendees, 200 sponsors, 300 speakers."

This document is the single source of truth for what "passes" means. It is referenced from:

- `docs/RELEASING.md` (major release checklist)
- `docs/SECURITY-CHECKLIST.md` (QA adjacency)
- `docs/testing-strategy.md` (load layer)
- `docs/runbooks/scale-acceptance-gate.md` (detailed scenario matrix and thresholds)
- `docs/runbooks/agent-qa-playbook.md`

**Related work**

- **#449** — DB indexes + hot-path hardening
- **#450** — Server-side pagination (inventory in `docs/list-pagination-inventory.md`)
- **#451** — Durable job queue (Inngest fan-out)
- **#100** — k6 load harness (`tests/load/event-day-spike.js`, `docs/runbooks/load-test.md`)
- **#1048** — This document + `scale-bar-check.mjs` (pagination enforcement)

## Acceptance Criteria (what must pass)

### 1. Server-side pagination on all growth lists (the checked criterion)

**Pass** if no user-facing `findMany` (or equivalent) on growth tables loads an unbounded collection into the client.

**Growth tables** (must be paginated or bounded):

- `Registration`
- `TicketOrder`
- `CFPSubmission`
- `SpeakerComm`
- `ScholarshipApplication`
- `VirtualRegistration`
- `GroupSeat`
- `KarmaLedgerEntry`
- `DomainEvent` (when used for lists)
- `BroadcastRecipient` / segment matches

**Allowed patterns** (enforced by `scripts/scale-bar-check.mjs`):

- `take` + `skip` (offset pagination via `list-pagination.ts`)
- `cursor` + `take+1` (keyset pagination via `list-pagination.ts`)
- `count` / `groupBy` / `aggregate` (no row materialization)
- Explicit `take: N` where `N` is a small, documented constant (catalogs, reports preview capped at <200)
- Export paths (CSV/full reports) — separate from UI lists

**The check** (`npm run scale:bar:check` or in CI):

- Scans all `*.ts` / `*.tsx` for Prisma `findMany` / `findFirst` calls on growth models.
- Flags calls lacking `take`, `cursor`, or a bounded-by-design comment marker.
- Advisory (non-blocking) until violations are triaged.
- Current violations are listed in the script output and `docs/list-pagination-inventory.md`.

### 2. Load / performance thresholds (run via #100 harness)

See `docs/runbooks/scale-acceptance-gate.md` §2 for exact p95, error-rate, saturation rules.

Key scenarios (`PROFILE=spike` against Preview/RC):

- `S-health`, `S-landing`, `S-register`, `S-checkout-probe`, `S-schedule`
- `S-broadcast` (enqueue + mock chunked worker — document boundary)
- `S-checkin` (opt-in or waived)
- Global: <1% errors, p95 <3s, no 5xx cliff, queue drains

### 3. DB indexes and query hardening

All list/hot paths must hit indexes (verified by EXPLAIN or query planner in load runs). See `docs/runbooks/query-indexes.md`.

### 4. Durable job queue for fan-out

Broadcasts, bulk invites, large exports must enqueue and chunk. Inline 10k loops are prohibited (see `docs/design/durable-job-queue.md`).

## How to use the check

```bash
# In any PR that touches list logic
npm run scale:bar:check

# Or as part of full gate
npm run gate  # if wired; currently runs via test-integrity / prebuild where appropriate
```

The script is part of the `scripts/*-check.mjs` family (like `audit-check.mjs`, `check-active-work.mjs`).

The test suite in `scripts/scale-bar-check.test.mjs` (using `node:test`) exercises fixture-based detection, safe patterns, and real-codebase scan — criterion-to-test mapping complete.

## Decision log

- **Advisory first** (per issue #1048 acceptance criteria and "no silent caps" posture).
- Blocking status to be decided after first full run and triage of violations (recorded in follow-up issue or PR comment).
- `list-pagination-inventory.md` serves as the living ledger of list status. The new `scripts/scale-bar-check.mjs` (with full test coverage in `scripts/scale-bar-check.test.mjs`) maps the pagination AC to an executable sensor that runs in CI and local gate.

**This bar is never "done".** Every major release must attach evidence from the k6 harness and a clean `scale-bar-check` run.

Last updated: 2026-08-04 (issue #1048). The `scale-bar-check` sensor and its comprehensive test suite (`scripts/scale-bar-check.test.mjs`) provide executable enforcement of the pagination criterion. Load gate remains in `tests/load/scale-acceptance.thresholds.json` and `docs/runbooks/scale-acceptance-gate.md`.
