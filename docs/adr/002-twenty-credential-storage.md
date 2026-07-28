# ADR-002: Twenty CRM credential storage (env-only vs encrypted-at-rest)

| Field | Value |
|---|---|
| **Status** | **Proposed — blocked on owner decision** |
| **Date** | 2026-07-27 |
| **Issue** | #881 (EPIC #875 Phase 6) |
| **Deciders** | Mark Hinkle (owner) — Tier C |
| **Related** | Monday.com uses env-only (`MONDAY_API_TOKEN`); field encryption (#95) |

---

## Context

ConferenceOS adds a **Twenty CRM export valve** (`TwentyAdapter`): one-way push
of registrations and sponsors over Twenty’s REST API with a Bearer API key.
Twenty may be **self-hosted** (organizer-controlled base URL) or Twenty Cloud.

Secrets today for external CRMs (Monday, HubSpot stubs) live in **deployment
environment variables**. `EventIntegration.config` is allowlisted to
**non-secret** mapping only (board ids, object names). That pattern is
implemented and shipped for Monday (#47).

Issue #881 requires an explicit call on **per-event credential storage** for
Twenty:

1. **Env-only** (same as Monday): `TWENTY_API_KEY` + optional `TWENTY_BASE_URL`
   on the deployment.
2. **Encrypted at rest** in the database (e.g. via `SECRETS_ENCRYPTION_KEY` /
   existing field-encryption primitives), so multi-tenant or multi-workspace
   keys can differ per event without redeploying env.

This is **Tier C** (secrets architecture). The adapter ships on the env-only
path so export works without waiting on the decision; switching later must not
require rewriting the adapter interface.

---

## Options considered

### A — Env-only (current default for this PR)

| Pros | Cons |
|------|------|
| Matches Monday / Resend / Luma patterns | One Twenty workspace per deployment |
| No schema / encryption key dependency | Operators rotate keys in Vercel/env, not UI |
| Zero risk of writing secrets into `EventIntegration.config` | Self-hosted multi-tenant orgs need separate deploys or shared key |
| Simple doctor/bootstrap checks | — |

**Implementation:** `TWENTY_API_KEY`, `TWENTY_BASE_URL` in env; object names in
event config only.

### B — Per-event encrypted credential store

| Pros | Cons |
|------|------|
| Different Twenty workspaces per event | Needs owner-approved encryption key ops |
| UI can accept/rotate keys without redeploy | Schema or encrypted column design |
| Aligns with future multi-org hosting | Higher blast radius if key management is wrong |
| | Must never log or return ciphertext/plaintext to clients |

**Implementation sketch (not built):** ciphertext column or sealed blob keyed by
`eventId` + `integrationId`, decrypt only in server-side adapter factory;
`SECRETS_ENCRYPTION_KEY` (or reuse field-encryption root) required in prod.

### C — Hybrid

Env as deployment default; optional encrypted per-event override when present.
Most flexible, most code paths to test and document.

---

## Decision (pending)

**Interim default for #881: Option A (env-only).**

Mark must choose A, B, or C before any work that:

- adds secret columns or encrypted integration credentials, or
- accepts API keys from organizer UI forms.

Until that call, the code **must not** persist `TWENTY_API_KEY` (or any
secret-looking key) into `EventIntegration.config` — the existing
`sanitizeIntegrationConfig` secret-key reject list already enforces this.

### Owner decision checklist

- [ ] Choose **A / B / C**
- [ ] If B or C: confirm encryption key name, rotation runbook, and whether
      Preview/Production share the same key material model as #95
- [ ] If B or C: open follow-up issue for schema + UI; keep adapter factory as
      the single resolve point (`apiKey` from env **or** decrypt)

---

## Consequences

- **Shipped now:** `TwentyAdapter` reads `TWENTY_API_KEY` / `TWENTY_BASE_URL`;
  docs and Integrations UI say env-only; ADR documents tradeoffs.
- **If Mark picks B/C later:** extend `getCrmAdapter("twenty")` resolution only;
  REST mapping, batching, and sync idempotency stay unchanged.
- **IMAP poller** remains out of scope until explicitly confirmed (not part of
  this credential decision).

---

## References

- Issue #881 acceptance criteria (credential storage Tier C)
- `docs/integrations/twenty.md`
- `src/lib/crm/twenty.ts`, `src/lib/integrations/config-fields.ts`
- Field encryption: #95 / `src/lib/field-encryption.ts`
