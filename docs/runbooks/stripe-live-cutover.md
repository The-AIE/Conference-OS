# Runbook: Stripe LIVE-mode cutover (#1366)

This is the operational go-live runbook: what the **owner** does by hand to turn
on real-money Stripe payments for one install, and how to tell an unset Stripe
environment from a decision to stay closed. It complements, and does not
repeat, `docs/runbooks/stripe-payments.md`, which documents how the payment
*code* behaves (shared PaymentIntents, refund ordering, idempotency). Read
that one for code behavior; read this one to actually flip the switch.

**Do not execute the "Owner-only cutover" section as an agent.** Issue #1366
splits this work into agent-safe preparation (this document) and owner-only
actions (provisioning the Stripe account, entering LIVE keys, enabling the
production webhook, authorizing real-money collection, running a real
purchase/refund). Mark decided on 2026-08-28 that Stripe is **not** required
for the then-scheduled launch (#1348). This is readiness work, not a launch
blocker. It is not a reading of any one install's live status.

## How to read the current state

Query `https://<install-origin>/api/status`. The route is public and
unauthenticated (`src/app/api/status/route.ts`) and reports configuration
without secret values.

`payments.status` of `not_configured` means `STRIPE_SECRET_KEY` and
`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` are not both set. `isStripeConfigured()`
in `src/lib/status.ts` requires both. Every checkout entry point calls
`getStripe()` (`src/lib/stripe.ts`), which throws `ERR_PAY_001` when
`STRIPE_SECRET_KEY` is unset, so checkout fails closed. That is not the same
thing as an owner decision to keep sales closed, and it is not proof the
install is in test mode.

A failed fetch, a non-JSON body, or a response with no `payments` component
is **unverified**. Do not treat that as `not_configured` or as sales closed.
Re-query before a cutover or a rollback and record the response you actually
got. Do not paste an old status reading into this runbook as if it were
current.

## Code paths (agent-safe preparation item 1)

**Checkout entry points** — both call `getStripe()` and create a Checkout
Session in `mode: 'payment'`:
- `src/app/api/checkout/route.ts` (single-registration checkout)
- `src/app/api/checkout/group/route.ts` (group order checkout)

Line numbers move. Re-read the file before citing one.

**Webhook handler** — `src/app/api/webhooks/stripe/route.ts`:
- Verifies the signature with `STRIPE_WEBHOOK_SECRET`
  (`stripe.webhooks.constructEvent`). If the env var is unset the handler
  logs an error and fails closed.
- Branches on `event.type` for the checkout lifecycle:
  `checkout.session.completed`, `checkout.session.expired`,
  `payment_intent.payment_failed`.
- Routes payment-lifecycle events (`isPaymentLifecycleEventType`) into
  `src/lib/registration-payment-state.ts`, which implements the external
  refund/dispute state machine (#1293) and the reject-and-refund
  reconciliation path (#1583/#1584) documented in
  `docs/runbooks/stripe-payments.md`.
- Routes hosted-invoice events (`isStripeInvoiceEventType`) into
  `src/lib/payments/stripe-invoice-webhook.ts`, which settles a paid ticket
  invoice, mirrors a void, and releases the seat hold of an uncollectible
  invoice (#525).
- Any event type not in the known set is rejected loudly, not silently
  ignored (`isKnownStripeWebhookEventType`) — invariant I6 in
  `registration-payment-state.ts`, "Unknown events are ignored loudly."

## Production webhook URL and event types (agent-safe preparation item 2)

**Webhook URL:** `https://<install-origin>/api/webhooks/stripe` — the
route file `src/app/api/webhooks/stripe/route.ts` maps to `/api/webhooks/stripe`
under Next's App Router. Use the install's own origin, not a sample host.

**Event types to subscribe, exactly this list** — the full known-type set is
the union of three arrays: the first two in `src/lib/registration-payment-state.ts`,
the third in `src/lib/payments/stripe-invoice-settlement.ts`:

Checkout lifecycle (`CHECKOUT_STRIPE_EVENT_TYPES`, re-read 2026-10-12):
- `checkout.session.completed`
- `checkout.session.expired`
- `payment_intent.payment_failed`

Payment lifecycle / external refunds & disputes (`PAYMENT_LIFECYCLE_EVENT_TYPES`):
- `charge.refunded`
- `refund.created`
- `refund.updated`
- `refund.failed`
- `charge.dispute.created`
- `charge.dispute.closed`

Hosted ticket invoices (`STRIPE_INVOICE_EVENT_TYPES`, #525):
- `invoice.paid`
- `invoice.voided`
- `invoice.marked_uncollectible`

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
   (`pk_live_<redacted>`) for the account that will process that install's payments.
2. On that install's Vercel project's **Production** environment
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
   `https://<install-origin>/api/webhooks/stripe`.
2. Subscribe every event type listed in the previous section, including the
   three hosted-invoice events — no more, no fewer.
3. Copy the webhook's **signing secret** (`whsec_<redacted>`) into
   `STRIPE_WEBHOOK_SECRET` on the same Vercel Production environment.

### Verification (do this before treating cutover as complete)
1. Re-query `https://<install-origin>/api/status` and confirm
   `payments.status` reads `operational`, not `not_configured`. A missing
   or failed status response does not confirm the open state.
2. Trigger a real low-risk purchase against a real ticket type on that install (per
   issue #1366's acceptance criteria) and confirm in the Stripe Dashboard
   that `checkout.session.completed` delivered successfully to the new
   webhook endpoint (200 response, no retries pending).
3. Confirm the corresponding `Registration` row transitioned to `CONFIRMED`
   and an `AuditLog` entry exists with the Stripe event id (invariant I7,
   `registration-payment-state.ts:17`).
4. If organizers will use **Send via Stripe**, confirm in the Stripe Dashboard
   that the endpoint lists `invoice.paid`, `invoice.voided`, and
   `invoice.marked_uncollectible`. Checkout verification does not exercise
   them; without them a paid hosted invoice never confirms its tickets.
5. Issue one owner-approved refund and confirm it reconciles locally
   (`docs/runbooks/stripe-payments.md`'s "Money-write ordering" section
   describes the expected sequence: Stripe call succeeds, then `AuditLog`,
   then status update, in one transaction).

### Rollback
Sales can be closed again without deleting any transaction history:
1. Clear `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` and `STRIPE_SECRET_KEY` (or
   revert them to test keys) on the Vercel Production environment and
   redeploy. `getStripe()` (`src/lib/stripe.ts:10-22`) throws `ERR_PAY_001`
   the moment `STRIPE_SECRET_KEY` is unset, so checkout fails closed
   immediately. Unset `STRIPE_SECRET_KEY` is fail-closed; it is not a stored
   claim that sales are closed on any particular install.
2. The webhook endpoint in the Stripe Dashboard can be disabled or deleted
   independently; existing `Registration`, `AuditLog`, and `PendingRefund`
   rows are untouched by either action.
3. Re-query `/api/status` and confirm `payments.status` reads
   `not_configured` again before considering rollback complete.
4. Hosted invoices already sent through Stripe stay payable after rollback,
   but ConferenceOS no longer settles or releases them. Before rolling back,
   list open invoices in the Stripe Dashboard and either void them there
   (while the webhook still delivers) or reconcile each one by hand afterwards.

## Confirm sales remain closed until go-live (agent-safe preparation item 4)

There is no code path that lets checkout proceed while `STRIPE_SECRET_KEY`
is unset: `getStripe()` throws `ERR_PAY_001`. That default is not a stored
reading of any install. Re-query `https://<install-origin>/api/status`
before treating sales as closed. A failed query is unverified.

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
