# Troubleshooting guide (error codes)

ConferenceOS tags failures with stable **error codes** (`ERR_<AREA>_<NNN>`).
Codes appear in:

- API JSON bodies: `{ "error": "…", "code": "ERR_AUTH_001", "requestId": "…" }`
- Structured server logs (JSON lines from `src/lib/logger.ts`)
- Client error-boundary / toast messages (`message (ERR_CLI_001)`)

Registry source of truth: `src/lib/errors.ts`. This document maps each code to
likely root causes and resolution steps for operators and agents.

**Correlation:** Middleware attaches `x-request-id` on every request/response.
Include that id when filing support tickets or searching logs.

**Out of scope here:** real-time alerting dashboards (F-42) and Sentry (F-46).
Those products should consume the same codes.

---

## Auth (`ERR_AUTH_*`)

| Code | Meaning | Common causes | Resolution |
|------|---------|---------------|------------|
| `ERR_AUTH_001` | Not signed in | Missing session cookie; expired Clerk session; API called without auth | Sign in again; confirm `CLERK_*` keys match the instance; for API clients send a valid session |
| `ERR_AUTH_002` | Forbidden / wrong role | User lacks `admin` / `checkin` / event scope | Grant role in Clerk `publicMetadata.role`; confirm the route’s gate (`requireAdmin`, `requireCheckinOrAdmin`) |
| `ERR_AUTH_003` | Auth provider not configured | Placeholder or missing Clerk keys | Set real `CLERK_SECRET_KEY` and `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`; open `/setup-required` until fixed |
| `ERR_AUTH_004` | Invalid/expired session | Clock skew; revoked session; bad token | Re-authenticate; check Clerk Dashboard sessions |

## Registration (`ERR_REG_*`)

| Code | Meaning | Common causes | Resolution |
|------|---------|---------------|------------|
| `ERR_REG_001` | Registration not found | Stale link; wrong event slug; deleted row | Re-register; verify `registrationId` + `eventSlug` pair |
| `ERR_REG_002` | Registration not completable | Status is not `PENDING` (cancelled/confirmed) | Start a new registration; inspect row status in DB |
| `ERR_REG_003` | Reservation expired | Inventory hold timed out before checkout | Register again promptly; review inventory TTL settings |
| `ERR_REG_004` | Missing register/checkout params | Client omitted `registrationId` or `eventSlug` | Fix the calling client; ensure query string is preserved |
| `ERR_REG_005` | Confirmation capability invalid or expired | Missing, malformed, expired, wrong-event, or registration-mismatched confirmation token | Re-open the original confirmation or checkout link that includes `token=`; do not treat a bare `registrationId` as a capability |

## Payments / Stripe (`ERR_PAY_*`)

| Code | Meaning | Common causes | Resolution |
|------|---------|---------------|------------|
| `ERR_PAY_001` | Stripe not configured | `STRIPE_SECRET_KEY` unset | Set key (test mode on non-prod); payment paths degrade with this message |
| `ERR_PAY_002` | Payment not completed | Webhook for unpaid/incomplete session | User must finish Checkout; ignore or retry when `paid` |
| `ERR_PAY_003` | Invalid webhook signature | Wrong `STRIPE_WEBHOOK_SECRET`; proxy mangled body | Use raw body; rotate/sync webhook secret with Stripe Dashboard |
| `ERR_PAY_004` | Webhook secret missing | `STRIPE_WEBHOOK_SECRET` unset in env | Add secret for the endpoint URL in the current environment |
| `ERR_PAY_005` | Missing payment metadata | Checkout Session created without `registrationId`/`eventId` | Fix session creation metadata in checkout routes |
| `ERR_PAY_006` | Missing `stripe-signature` | Non-Stripe client hitting webhook URL | Only Stripe should POST `/api/webhooks/stripe` |
| `ERR_PAY_007` | Payment processing failed | Stripe API outage; confirm step threw | Check Stripe status + server logs for the request id |

## SMS / Twilio (`ERR_SMS_*`)

| Code | Meaning | Common causes | Resolution |
|------|---------|---------------|------------|
| `ERR_SMS_001` | Twilio not configured | Missing `TWILIO_ACCOUNT_SID` / token / from number | SMS is optional — set env to enable; otherwise sends are skipped |
| `ERR_SMS_002` | Invalid phone number | Non-E.164 / unparseable input | Collect valid numbers; see `normalizePhone` in `src/lib/twilio.ts` |
| `ERR_SMS_003` | Delivery failed | Twilio 4xx/5xx; network timeout | Check Twilio logs; verify Messaging Service SID / geo permissions |
| `ERR_SMS_004` | Invalid SMS body | Empty body or >1600 chars | Truncate/template content before send |

## Email / Resend (`ERR_EMAIL_*`)

| Code | Meaning | Common causes | Resolution |
|------|---------|---------------|------------|
| `ERR_EMAIL_001` | Resend not configured | `RESEND_API_KEY` missing | Email is optional — set key to enable delivery |
| `ERR_EMAIL_002` | Delivery failed | Resend rejection; domain not verified | Verify sending domain; inspect Resend dashboard |
| `ERR_EMAIL_003` | Missing Svix signature headers | Non-Resend client hitting `/api/webhooks/resend` or inbound email | Only Resend/Svix should POST those URLs |
| `ERR_EMAIL_004` | Invalid Svix signature | Wrong `RESEND_WEBHOOK_SECRET`; proxy mangled body | Rotate/sync the webhook secret with Resend |

## Integrations (`ERR_INT_*`)

| Code | Meaning | Common causes | Resolution |
|------|---------|---------------|------------|
| `ERR_INT_001` | Integration not configured | ESP/CRM/Slack/ads env missing | Feature degrades; configure only when needed |
| `ERR_INT_002` | Upstream request failed | 4xx/5xx from provider API | Check provider status + credentials |
| `ERR_INT_003` | Provider init failed | Bad config shape; factory throw | Fix provider config; see ESP/CRM adapter logs |

## Background jobs / Inngest (`ERR_JOB_*`)

| Code | Meaning | Common causes | Resolution |
|------|---------|---------------|------------|
| `ERR_JOB_001` | Job failed | Step exception; bad data | Open Inngest run; inspect step error + `code` in logs |
| `ERR_JOB_002` | Dependency unavailable | Resend/Twilio unconfigured during job | Expected degrade — configure provider or accept skip |
| `ERR_JOB_003` | Job delivery failed | Email/SMS send failed inside a job | Fix provider errors; job may retry per Inngest config |
| `ERR_JOB_004` | DSAR request stuck PROCESSING | Erasure/export crashed mid-run; request never reached COMPLETED/FAILED | Watchdog marks it FAILED (never COMPLETED). Re-trigger erasure from Compliance → Data requests; skip-if-redacted is idempotent |

## API generic (`ERR_API_*`)

| Code | Meaning | Common causes | Resolution |
|------|---------|---------------|------------|
| `ERR_API_001` | Validation failed (422) | Zod/query/body validation failure | Fix client payload; read validation message |
| `ERR_API_002` | Not found | Unknown slug/id | Confirm resource exists and is public/authorized |
| `ERR_API_003` | Invalid JSON body | Malformed `Content-Type`/body | Send valid JSON with `application/json` |
| `ERR_API_004` | Internal server error | Unhandled exception | Search logs by `requestId` / stack in non-prod |
| `ERR_API_005` | Method not allowed | Wrong HTTP verb | Use the method documented for the route |
| `ERR_API_006` | Conflict (409) | Valid request rejected by current state | Duplicate, already-open CFP, already-reviewed |

## Database (`ERR_DB_*`)

| Code | Meaning | Common causes | Resolution |
|------|---------|---------------|------------|
| `ERR_DB_001` | Connection failed | Neon sleep/cold start; bad `DATABASE_URL`; network | Confirm `DATABASE_URL` (pooled host); see runbook `query-indexes.md` |
| `ERR_DB_002` | Query failed | Constraint/schema drift; bug | Inspect Prisma error code in logs; never expose raw SQL to users |
| `ERR_DB_003` | Record not found | Race; stale id | Treat as 404; re-fetch parent resource |

## Client (`ERR_CLI_*`)

| Code | Meaning | Common causes | Resolution |
|------|---------|---------------|------------|
| `ERR_CLI_001` | React render crash | UI bug; bad prop | Reproduce; check browser console structured log |
| `ERR_CLI_002` | Client request failed | Network; 5xx from API | Retry; inspect Network tab for `code` in JSON body |

---

## Operator playbook

1. **Reproduce** with the same role and environment (Production vs Preview).
2. **Collect** `code`, `requestId` (response header or body), timestamp, and path.
3. **Search logs** for the JSON field `"code":"ERR_…"` or `"requestId":"…"`.
4. **Check env gates** — only `DATABASE_URL` is required; Stripe/Twilio/Resend/Clerk
   are optional and should degrade with `ERR_*_001` / `ERR_AUTH_003` rather than crash.
5. **Escalate** only after confirming configuration is correct; open an issue with code + request id.

## Adding a new error code

1. Append a definition to `ERROR_CODES` in `src/lib/errors.ts` (never renumber).
2. Add a row to this document.
3. Prefer `appError('ERR_…')`, `errorResponse('ERR_…')`, and `createLogger(scope)`
   over bare `throw new Error` / `console.error`.
4. Cover the new code in `tests/unit/errors.test.ts` if behavior is non-trivial.

Settings actions use the canonical `ERROR_CODES` registry and `ActionResult` envelope. Clients classify a refusal by code and display their own registry copy, so a rolling copy change does not become an uncertain save. Only definite persistence refusals (missing row, unique or foreign-key rejection) are classified as not committed; unknown write or revalidation failures remain ambiguous.

| Code | Meaning |
|---|---|
| `ERR_API_007` | Save refused before writing |
| `ERR_API_008` | Invalid branding URL |
| `ERR_API_009` | Invalid travel content |
| `ERR_API_010` | Invalid ticket URL |
| `ERR_API_011` | Invalid avatar URL |
| `ERR_API_012` | Invalid justification ROI |
| `ERR_API_013` | Preserved volunteer records prevent deletion |
| `ERR_API_014` | Event deletion stopped before its transaction |
| `ERR_INT_004` | Webhook provider rejected a connection test |
