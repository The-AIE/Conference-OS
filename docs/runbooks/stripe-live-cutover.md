# Runbook: Stripe LIVE-mode cutover for ATA production (#1366)

This is the operational go-live runbook: what the **owner** does by hand to turn
on real-money Stripe payments on `events.allthingsai.org`, and what "closed"
looks like today so nobody mistakes drift for a decision. It complements, and
does not repeat, `docs/runbooks/stripe-payments.md`, which documents how the
payment *code* behaves (shared PaymentIntents, refund ordering, idempotency).
Read that one for code behavior; read this one to actually flip the switch.

**Do not execute the "Owner-only cutover" section as an agent.** Issue #1366
splits this work into agent-safe preparation (this document) and owner-only
actions (provisioning the Stripe account, entering LIVE keys, enabling the
production webhook, authorizing real-money collection, running a real
purchase/refund). Mark decided on 2026-08-28 that Stripe is **not** required
for the 2026-09-15 ATA launch (#1348) — this is post-launch readiness work,
not a launch blocker.

## Current state (reverified live, 2026-09-03)

`https://events.allthingsai.org/api/status` is a public, unauthenticated
endpoint (`src/app/api/status/route.ts:16-20`, "Never requires auth (#10,
#385)") that reports configuration state without exposing secret values. A
live query on 2026-09-03 returned:

```json
{
  "version": "f3ba417",
  "components": [
    { "id": "payments", "status": "not_configured",
      "description": "Stripe credentials are not configured." }
  ]
}
```

**Sales are closed today: Stripe is entirely unconfigured on the ATA
production install, not merely test-mode.** `isStripeConfigured()`
(`src/lib/status.ts:102-107`) requires both `STRIPE_SECRET_KEY` and
`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` to be non-empty; neither is set. Every
checkout entry point calls `getStripe()` (`src/lib/stripe.ts:10-22`), which
throws `ERR_PAY_001` if `STRIPE_SECRET_KEY` is unset — checkout fails closed,
not silently degraded. This supersedes the "test-mode only" status line in
`docs/runbooks/stripe-payments.md` (last updated 2026-08-10) for the ATA
install specifically; that file's code-behavior documentation is still
accurate, only its "current status" framing has moved from test-mode to
fully-unconfigured.

**Deployed revision reverified against this documentation pass:** the live
`version` field above (`f3ba417`) is the deployed commit's short SHA
(`resolveStatusVersion`, `src/lib/status.ts:146,161` — 7-char
`VERCEL_GIT_COMMIT_SHA`). Full SHA:
`f3ba41790c30ac67008da38491e7cc87f4455271` (a merge commit onto a
`promote-ata-v1` branch, not directly on `main`). Diffing that revision
against `origin/main` for every file this runbook cites —
`src/app/api/webhooks/stripe/route.ts`, `src/lib/registration-payment-state.ts`,
`src/lib/stripe-mode.ts`, `src/lib/status.ts` — produced **zero differences**
(`git diff f3ba417 origin/main -- <those paths>`, run 2026-09-03). The code
paths described below match what's actually live, not just what's on `main`.
Re-run that diff before relying on this runbook again if meaningful time has
passed; do not assume this equivalence still holds without re-checking.

## Code paths (agent-safe preparation item 1)

**Checkout entry points** — both call `getStripe()` and create a Checkout
Session in `mode: 'payment'`:
- `src/app/api/checkout/route.ts:196` (single-registration checkout,
  `stripe.checkout.sessions.create` at lines 235 and 270 for two branches)
- `src/app/api/checkout/group/route.ts:158` (group order checkout,
  `stripe.checkout.sessions.create` at lines 189 and 213)

**Webhook handler** — `src/app/api/webhooks/stripe/route.ts`:
- Verifies the signature with `STRIPE_WEBHOOK_SECRET`
  (`route.ts:630-640`, `stripe.webhooks.constructEvent`); if the env var is
  unset it logs an error and fails closed (`route.ts:631-632`).
- Branches on `event.type` for the checkout lifecycle:
  `checkout.session.completed` (`route.ts:665`),
  `checkout.session.expired` (`route.ts:1020`),
  `payment_intent.payment_failed` (`route.ts:1050`).
- Routes payment-lifecycle events (`route.ts:648`,
  `isPaymentLifecycleEventType`) into
  `src/lib/registration-payment-state.ts`, which implements the external
  refund/dispute state machine (#1293) and the reject-and-refund
  reconciliation path (#1583/#1584) documented in
  `docs/runbooks/stripe-payments.md`.
- Any event type not in the known set is rejected loudly, not silently
  ignored (`route.ts:1068-1070`, `isKnownStripeWebhookEventType`) — this is
  invariant I6 in `registration-payment-state.ts:16`, "Unknown events are
  ignored loudly."

## Production webhook URL and event types (agent-safe preparation item 2)

**Webhook URL:** `https://events.allthingsai.org/api/webhooks/stripe` — the
route file `src/app/api/webhooks/stripe/route.ts` maps to `/api/webhooks/stripe`
under Next's App Router; `events.allthingsai.org` is the ATA production
install's domain (`docs/DEPLOYMENT.md:5`, "Customer installs (e.g.
`conference-os-ata` / events.allthingsai.org)").

**Event types to subscribe, exactly this list** — the full known-type set is
the union of two arrays, both in `src/lib/registration-payment-state.ts`:

Checkout lifecycle (`CHECKOUT_STRIPE_EVENT_TYPES`, lines 42-46):
- `checkout.session.completed`
- `checkout.session.expired`
- `payment_intent.payment_failed`

Payment lifecycle / external refunds & disputes (`PAYMENT_LIFECYCLE_EVENT_TYPES`,
lines 48-55):
- `charge.refunded`
- `refund.created`
- `refund.updated`
- `refund.failed`
- `charge.dispute.created`
- `charge.dispute.closed`

Subscribing to a type outside this list is harmless (rejected loudly per I6
above) but pointless. Subscribing to fewer than this list silently reintroduces
the exact gap #1293 closed — do not trim it without also removing the
corresponding handler.

## Redacted runbook: owner key entry, webhook creation, verification, rollback (agent-safe preparation item 3)

**Everything in this section is a step Mark executes by hand.** No agent
enters, generates, or handles a real key value — see AGENTS.md's "Secret
values" owner gate. Placeholder syntax only below; no real key ever appears
in this file, git history, or an issue/PR comment.

### Key entry
1. In the Stripe Dashboard, switch to **Live mode** and obtain the LIVE
   secret key (`sk_live_<redacted>`) and LIVE publishable key
   (`pk_live_<redacted>`) for the account that will process ATA payments.
2. On the `conference-os-ata` Vercel project's **Production** environment
   only (never Preview/Development — those must stay on test keys per
   `docs/runbooks/stripe-payments.md`'s test-mode discipline), set:
   - `STRIPE_SECRET_KEY` = the LIVE secret key
   - `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` = the LIVE publishable key
3. Redeploy (or wait for the next Production deploy) so the new env vars take
   effect. `isTestMode()` (`src/lib/stripe-mode.ts:46-53`) flips to `false`
   automatically the moment the publishable key no longer starts with
   `pk_test_` — there is no separate mode flag to toggle.

### Webhook creation
1. In the Stripe Dashboard (Live mode), create a webhook endpoint pointing at
   `https://events.allthingsai.org/api/webhooks/stripe` (confirmed above).
2. Subscribe exactly the nine event types listed in the previous section —
   no more, no fewer.
3. Copy the webhook's **signing secret** (`whsec_<redacted>`) into
   `STRIPE_WEBHOOK_SECRET` on the same Vercel Production environment.

### Verification (do this before treating cutover as complete)
1. Re-query `https://events.allthingsai.org/api/status` and confirm
   `payments.status` reads `operational`, not `not_configured` — this is the
   same public endpoint used above to confirm the current closed state, so
   it's also the confirmation instrument for the open state.
2. Trigger a real low-risk purchase against a real ATA ticket type (per
   issue #1366's acceptance criteria) and confirm in the Stripe Dashboard
   that `checkout.session.completed` delivered successfully to the new
   webhook endpoint (200 response, no retries pending).
3. Confirm the corresponding `Registration` row transitioned to `CONFIRMED`
   and an `AuditLog` entry exists with the Stripe event id (invariant I7,
   `registration-payment-state.ts:17`).
4. Issue one owner-approved refund and confirm it reconciles locally
   (`docs/runbooks/stripe-payments.md`'s "Money-write ordering" section
   describes the expected sequence: Stripe call succeeds, then `AuditLog`,
   then status update, in one transaction).

### Rollback
Sales can be closed again without deleting any transaction history:
1. Clear `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` and `STRIPE_SECRET_KEY` (or
   revert them to test keys) on the Vercel Production environment and
   redeploy. `getStripe()` (`src/lib/stripe.ts:10-22`) throws `ERR_PAY_001`
   the moment `STRIPE_SECRET_KEY` is unset, so checkout fails closed
   immediately — the same mechanism that keeps sales closed today.
2. The webhook endpoint in the Stripe Dashboard can be disabled or deleted
   independently; existing `Registration`, `AuditLog`, and `PendingRefund`
   rows are untouched by either action.
3. Re-query `/api/status` and confirm `payments.status` reads
   `not_configured` again before considering rollback complete.

## Confirm sales remain closed until go-live (agent-safe preparation item 4)

Confirmed live above: `payments.status` = `not_configured` as of
2026-09-03T14:26:10Z. This is the fail-closed default, not a flag someone
has to remember to leave off — there is no code path that lets checkout
proceed while `STRIPE_SECRET_KEY` is unset. Re-run the curl in "Current
state" above at any time to reconfirm; it requires no credentials.

## What this document does not cover

- Choosing or authorizing the Stripe account, the on-sale date, or any
  pricing/ticket-ladder decision — those are owner decisions tracked in
  issue #1366's "Owner-only cutover" section and its #1072 dependency
  (Stripe TEST-mode setup and checkout/webhook validation).
- The shared-PaymentIntent group-refund pattern, idempotency keys, and the
  external refund/dispute state machine — see `docs/runbooks/stripe-payments.md`.
- Test-mode setup and checkout/webhook validation outside Production — see
  issue #1072.

## Related

- Issue #1366 — October ticket-sales gate: configure and verify Stripe
  production payments (this document satisfies its "Agent-safe preparation"
  checklist).
- `docs/runbooks/stripe-payments.md` — Stripe payment-code behavior
  reference (shared PaymentIntents, refund ordering, idempotency, external
  refund/dispute reconciliation).
- `docs/runbooks/demo-refresh.md` — structural precedent for an operational
  runbook with an explicit safety-boundary section.
- Issue #1293 — external refund/dispute webhook handling (implemented).
- Issue #1583 / #1584 — reject-and-refund reconciliation.
