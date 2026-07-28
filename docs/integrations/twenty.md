# Twenty CRM — export valve

**Status:** Implemented (env-only credentials)  
**Issue:** #881 (EPIC #875 Phase 6)  
**License boundary:** Twenty is **AGPL**. ConferenceOS integrates over the
**public HTTP API only**. Do not bundle, fork, vendor, or copy Twenty source
into this repository.

---

## What this integration does

ConferenceOS is the **system of record** for registrations, sponsors, and event
ops. Twenty is an **export target** (one-way push valve), not a foundation CRM.

| Direction | Supported? | Notes |
|-----------|------------|--------|
| Push registrations → Twenty People (or custom object) | Yes | REST create / batch create |
| Push sponsors → Twenty Companies (or custom object) | Yes | REST create / batch create |
| Pull records for inspection | Yes | Best-effort list + cursor |
| Two-way sync / overwrite ConferenceOS from Twenty | **No** | Out of scope |
| Bundle or run Twenty inside ConferenceOS | **No** | AGPL boundary |
| IMAP inbox poller | **No** | Demand-gated; do not build unless Mark confirms |

---

## Setup

### 1. API key

In Twenty: **Settings → API & Webhooks → + Create key**. Copy once.

Set deployment env (Vercel / local `.env`):

```bash
TWENTY_API_KEY="…"           # required
TWENTY_BASE_URL=""           # optional; default https://api.twenty.com
```

Self-hosted example:

```bash
TWENTY_BASE_URL="https://crm.example.com"
```

### 2. Object mapping (non-secret)

On the organizer Integrations page, configure the **Twenty CRM** card:

| Field | Default | Purpose |
|-------|---------|---------|
| People / registrations object | `people` | Plural object name for registration export |
| Companies / sponsors object | `companies` | Plural object name for sponsor export |
| Default object (fallback) | `people` | Used when a type-specific name is empty |

Custom object names are provisioned via Twenty’s **Metadata API**
(`POST /rest/metadata/objects`) when missing (best-effort).

**Never** put the API key in event config. Secret-looking keys are rejected by
`sanitizeIntegrationConfig`.

### 3. Credentials decision (Tier C)

Default is **env-only** (same family as Monday). Per-event encrypted storage
needs an owner call — see
[`docs/adr/002-twenty-credential-storage.md`](../adr/002-twenty-credential-storage.md).

---

## Rate limits and batching

From Twenty’s published API docs:

| Limit | Value |
|-------|-------|
| Requests | **100 per minute** |
| Batch size | **60 records per call** |

ConferenceOS:

- Exposes `batchLimits` on `CrmAdapter` (`src/lib/crm/adapter.ts`)
- Implements pure helpers in `src/lib/crm/batch.ts`
- Paces bulk export with `createRequestThrottle` so large jobs (e.g. 5,000
  records) complete without rate-limit failure
- Treats CrmSync **SUCCESS** as idempotent so retries are **resumable**

Monday.com is unaffected (sequential GraphQL `create_item`, `maxRecordsPerBatch: 1`).

---

## Auth and transport

```http
Authorization: Bearer <TWENTY_API_KEY>
Content-Type: application/json
```

Core paths used by the adapter:

- `POST /rest/{object}` — single create  
- `POST /rest/batch/{object}` — batch create (≤ 60); falls back to single create if unsupported  
- `GET /rest/{object}?limit=` — pull  
- `GET|POST /rest/metadata/objects` — list / create custom objects  
- `GET /rest/people?limit=1` — connection test  

---

## Operator tips

- Prefer **batch + throttle** for imports; do not hammer single-record create
  without pacing.
- Re-run bulk export after failures — already-synced rows skip via CrmSync.
- Doctor / bootstrap list `TWENTY_API_KEY` as a feature-level optional env.

---

## Code map

| Path | Role |
|------|------|
| `src/lib/crm/twenty.ts` | `TwentyAdapter` |
| `src/lib/crm/batch.ts` | Pure batch / throttle helpers |
| `src/lib/crm/adapter.ts` | `CrmAdapter` contract + `getCrmAdapter("twenty")` |
| `src/lib/crm/sync.ts` | Idempotent push + throttled bulk |
| `src/lib/integrations/config-fields.ts` | Non-secret object mapping |
| `src/lib/integrations/catalog.ts` | Integrations inventory card |
