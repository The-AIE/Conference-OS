# Webhooks

Inbound provider callbacks. **Not** API-key authenticated. Signature headers
are mandatory in production configurations.

## Stripe — `POST /api/webhooks/stripe`

**Handler:** `src/app/api/webhooks/stripe/route.ts`  
**Auth:** `stripe-signature` verified with `STRIPE_WEBHOOK_SECRET`  
**Error codes:** `ERR_PAY_003` (bad signature), `ERR_PAY_004` (secret missing),
`ERR_PAY_006` (missing header) via `src/lib/errors.ts`.

### Purpose

On paid Checkout Sessions, confirm the matching registration (inventory-safe),
record payment intent id / amount, and fan out:

- Slack / Discord registration-confirmed notifications
- Referral attribution (`tryAttributeReferralOnRegistration`)
- Webinar registrant sync dispatch (`onRegistrationConfirmedForWebinarSync`)

### Configure

1. Stripe Dashboard → Webhooks → endpoint  
   `https://<deployment>/api/webhooks/stripe`
2. Set `STRIPE_WEBHOOK_SECRET` in the environment (see `.env.example`).
3. Local: Stripe CLI forward to `http://localhost:3111/api/webhooks/stripe`.

### Client expectations

Integrators do **not** call this route. Point Stripe at it. Retries are Stripe’s
responsibility; the handler is idempotent for already-`CONFIRMED` registrations
with the same payment intent.

## Twilio SMS — `POST /api/webhooks/twilio/sms`

**Handler:** `src/app/api/webhooks/twilio/sms/route.ts`  
**Auth:** `X-Twilio-Signature` when Twilio is configured (`validateTwilioSignature`)  
**Content-Type:** `application/x-www-form-urlencoded` (Twilio default)

### Purpose

Honor STOP / opt-out language by flipping `CommPreference` SMS marketing and
event_updates to opted out (`applySmsStop`). Always returns TwiML-friendly 200
when possible so Twilio does not retry-storm if misconfigured.

### `GET /api/webhooks/twilio/sms`

Lightweight discovery/health for the SMS webhook path (no signature).

### Configure

1. Twilio Messaging → webhook URL  
   `https://<deployment>/api/webhooks/twilio/sms`
2. Twilio credentials + auth token for signature validation (`src/lib/twilio.ts`).

## Related platform webhooks / callbacks

These are OAuth/browser flows, not payment/SMS webhooks — listed in
[inventory.md](./inventory.md):

- `/api/integrations/{google-ads,linkedin,meta}/{connect,callback,disconnect}`
- `/api/inngest` — Inngest platform serve endpoint (not a public integration)

## Outbound webhooks

Organizer-configured outbound event webhooks (if enabled in product settings)
are separate from these inbound provider routes. Check the organizer integrations
UI and Prisma models; do not invent a public “list webhooks” REST endpoint
unless a handler exists under `src/app/api`.
