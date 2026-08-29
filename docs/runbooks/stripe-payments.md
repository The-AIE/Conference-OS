# Runbook: Stripe payments

**Status:** production is test-mode only as of 2026-08-10 (verified: publishable
key on the canonical deploy is `pk_test_...`; the ATA install has no Stripe
env vars configured at all and fails closed on checkout). No real money moves
through this code today. Read this before that changes.

## The one thing to never forget: shared PaymentIntents on group orders

**A single Stripe PaymentIntent can back many `Registration` rows.** Group
orders (`src/app/api/checkout/group/route.ts`, the group registration flow)
charge the whole order as one Checkout Session, and the webhook
(`src/app/api/webhooks/stripe/route.ts`) stamps the **same**
`stripePaymentId` onto every seat's `Registration` row.

This means: **never call any Stripe API against a `stripePaymentId` without
first checking whether other live registrations share it.** Refunding,
canceling, or otherwise mutating "the payment" for one seat can silently
affect the whole group if you don't scope the action to that seat's actual
paid amount.

- The bulk refund tool (`bulkRefundRegistrations`,
  `src/app/(admin)/organizer/events/[slug]/tickets/actions.ts`) is the
  reference implementation of the correct pattern: it queries all **live**
  (non-`CANCELLED`) registrations sharing a `stripePaymentId`, resolves a
  per-seat amount (`paidAmountCents`, falling back to the group order's
  `unitPriceCents`), and **refuses** to refund a shared PaymentIntent when no
  reliable per-seat amount exists — it never falls back to an amount-less
  full-PI refund. Copy this pattern for any new Stripe mutation that touches
  a `Registration`.
- This was a real, confirmed bug caught by review before merge (2026-08-10,
  PR #1294): the first implementation passed no `amount` to
  `stripe.refunds.create`, which Stripe interprets as "refund the entire
  remaining balance on the PaymentIntent" — refunding one seat of a 5-seat
  group order would have refunded the whole order while the other 4 seats
  stayed valid tickets. Caught independently by three review lenses before
  it ever ran against a real payment.

## Money-write ordering: audit before status

When a Stripe money-moving call succeeds, **Stripe's state is the fact.**
Any local DB write (registration status, `AuditLog`) that follows is
bookkeeping, and bookkeeping can fail independently of the money having moved.
The established pattern (`bulkRefundRegistrations`):

1. Call Stripe. If it fails, nothing changed — report a plain failure.
2. If Stripe succeeds, write `AuditLog` **first**, then the status update,
   inside one transaction.
3. If the DB transaction fails after a successful Stripe call, report the
   item as **refunded-but-unrecorded** (with the Stripe refund/charge id) —
   never as a plain failure. An operator who sees "failed" will assume no
   money moved and do nothing; that's the dangerous outcome.

## Idempotency

Every Stripe write in this codebase uses an explicit `idempotencyKey`
(pattern: `conference-os-<action>-<registrationId>`) so a retried admin click
or a retried serverless invocation cannot double-charge or double-refund.
Keep this pattern for any new Stripe-writing code path — do not add a new
mutation without one.

## External events (refunds/disputes issued outside the app)

**Known gap, tracked:** the webhook only handles
`checkout.session.completed`. A refund issued from the Stripe dashboard, by
Stripe support, or a chargeback dispute is currently invisible to the app —
the registration stays `CONFIRMED`. Tracked as
[#1293](https://github.com/The-AIE/conference-os/issues/1293), with a
researched design (external reference projects, none used by ConferenceOS
itself — Cal.com / the stripe-sync-engine project (historical Supabase origin, now maintained by Stripe) / t3dotgg
stripe-recommendations patterns) locked in the issue:

- Subscribe `refund.created` / `refund.failed` / `charge.dispute.created` /
  `charge.dispute.closed` — **not** `charge.refunded`, whose `amount_refunded`
  is cumulative; `refund.created` carries the individual refund's amount and
  metadata, which is what shared-PaymentIntent seat mapping needs.
- React, don't sync (one install, low volume) — but re-fetch the Refund
  object from the API on every event rather than trusting the embedded
  payload.
- Every refund the bulk-refund tool issues stamps
  `metadata.registrationId` on the Stripe Refund object specifically so this
  future handler can map external-observed refunds to seats exactly instead
  of amount-guessing.
- Dedupe on the Refund id (unique constraint), not the event id — collapses
  both webhook retries and different event types describing the same refund.
- Never auto-cancel on a dispute (disputes can be won) — record and surface,
  don't mutate registration state.

## API-shape facts: verify, don't remember

Stripe's Node SDK and API drift. Before writing or reviewing code that
depends on a specific Stripe parameter name, field shape, or event semantics,
pull current docs via Context7 (confirmed indexed: `/websites/stripe`,
`/stripe/stripe-node`) rather than relying on trained knowledge — see fleet
doctrine item 9 (`docs/process/fleet-doctrine-2026-08-10.md`). This verifies
API shape, not domain logic — it would not have caught the shared-PaymentIntent
bug above, which was a logic error, not a wrong parameter name.

## Reject-and-refund reconciliation (#1583 / #1584)

The reject-and-refund path (`refundCapturedPayment`,
`src/app/api/webhooks/stripe/route.ts`) refunds a captured payment when a
checkout is rejected (demo-mode event, or an already-cancelled/expired
order) — never keeps money for a ticket that won't be fulfilled. It cannot
confirm a `pending` refund's eventual outcome synchronously, so:

- A `PendingRefund` row (keyed by the Stripe refund id) is created whenever
  the outcome isn't `'succeeded'` immediately.
- `refund.updated` / `refund.failed` (already wired for #1293's external-
  refund handling, `registration-payment-state.ts`) close it out: a new
  `resolvePendingRefundIfNeeded` branch runs BEFORE #1293's own
  `LIVE_PAID`-status logic, because the registration here is already
  `CANCELLED` by the time the webhook arrives and would otherwise be
  invisible to that logic entirely. **If you're debugging why an external
  refund/dispute event seems to have "done nothing," check for a matching
  `PendingRefund` row first** — this path returns before #1293's logic
  ever runs.
- A stuck `PendingRefund` (still `PENDING` past 48h) is surfaced by the
  `pending-refund-reconcile` Inngest sweep
  (`src/inngest/pending-refund-reconciliation.ts`) as a
  `ERR_PAY_LOG_PENDING_REFUND_STUCK`-coded log line — it does not
  auto-resolve; that needs a human to check Stripe directly (the webhook
  delivery may simply have been lost) and, once the true state is known,
  update the `PendingRefund` row's `status` by hand.
- A `PendingRefund.status = 'FAILED'` row (`ERR_PAY_LOG_CAPTURED_PAYMENT_
  REFUND_FAILED`, same code #1583 uses for its own synchronous failure) is
  the durable "manual refund required" signal — the charge was never
  refunded and the registrant is out that money until someone in Stripe's
  dashboard resolves it (retry the refund, or a manual payout/adjustment).

## Related

- `docs/process/fleet-doctrine-2026-08-10.md` — review-process doctrine this
  runbook's "caught by review" claims trace back to.
- Issue #1293 — external refund/dispute webhook handling
  (`registration-payment-state.ts`; implemented, not just designed).
- Issue #92 (closed) — the original "Stripe is test-mode, rotate the key at
  go-live" tracking issue; this runbook is what to read *when* that happens,
  not a substitute for it.
