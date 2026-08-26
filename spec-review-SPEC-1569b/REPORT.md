# Spec review — SPEC-1569b.md

## Lens: mechanism
## MUST CHANGE BEFORE IMPLEMENTATION

1. **Stop claiming expire prevents the charge.** Expire only `open` sessions. The toggle-race Pay click is `complete` (processing may still be in progress). Completed+paid is a refund, not a no-op.
2. **Delete “same transaction” / “one committed unit” / “no window.”** Stripe I/O is not in a Prisma transaction. Keep `#1464` ordering: conditional local cancel (still `PENDING` and `event.demoMode: true`), expire only if that cancel took effect. Do not hold SERIALIZABLE across Stripe.
3. **Completed-is-no-op is a money bug.** Pin the four-way branch in claim 2. Do not cancel/refund seats that were already CONFIRMED/PAID before the toggle.
4. **Group path is unspecified and currently 500s.** Sweep `GroupOrder.stripeCheckoutSessionId`; pin local EXPIRED vs CANCELLED; `confirmPaidGroupOrder` must reject+refund instead of throw; refund the **order** PI once.
5. **Refund is the money guarantee, not unreachable.** Predicate = refused fulfillment of a captured PI (survives demoMode flipped back off). Refund after DB commit, Stripe idempotency key, non-2xx if refund fails, retry of `already_cancelled` still refunds, `#1293` `charge.refunded` is a no-op on already-CANCELLED.
6. **Do not add `checkDemoEvent` or require 403** on checkout routes that already guard via loaded `event.demoMode` and redirect.
7. **Split the toggle-race test.** Asserting `expire` was called does not entail no charge. “Skip expire → RED” is vacuous once refund exists. Require the separate tests in claim 7.

Without those, implementation will re-ship `#1574` (cancel fulfillment, keep the charge) for every Pay that lands after the session leaves `open` — which is the race the spec exists to close.

<details><summary>full</summary>

I'll review the spec against the real checkout, toggle, and payment-confirm paths so each claim is judged by what would actually be checked, not by the labels in the write-up.Existing demo-mode tests already expire sessions on toggle; next I’ll read the toggle action, checkout routes, and webhook confirm paths against the spec’s claims.The toggle already expires single-ticket sessions; I need the rest of that action, the webhook refund path, and whether group orders are actually in the same unit.Stripe expire only works on `open` sessions; I’m checking the session-status definitions so the “completed is a no-op” claim can be judged against what Stripe actually does.**No. Expire-on-toggle does not establish “a demo event never lets a real card be charged.”** It closes *open* Checkout Sessions. The toggle race the spec names is the buyer clicking Pay as the organizer flips the flag — and that is exactly when Stripe has already left `open`, so expire is an error, not a prevention.

Stripe’s own status definitions:

- `open` — “Payment processing has not started”
- `complete` — “Payment processing may still be in progress”
- expire — only allowed in `open`; otherwise it errors

The money invariant is “no captured PaymentIntent remains un-refunded after we refuse to fulfill.” That is the refund path, which the spec labels unreachable.

---

## Claim by claim

### 1. “Prevent the charge from ever completing”

> “A demo-mode event must never let a real card be charged. … Prevent the charge from ever completing.”
>
> “in the SAME transaction that flips `demoMode`, **expire every still-payable Stripe Checkout Session** … Serialize so there is no window where demoMode is true but a payable session for the event still exists.”

**What would actually be checked:** `stripe.checkout.sessions.expire(id)` was called for stored session ids while `Event.demoMode` was written.

**Does that entail the claim?** No.

- Expire only works on `open`. After Pay, status is `complete` and “payment processing may still be in progress.” Expire then returns an error. The charge can still complete.
- Expire is an HTTP call to Stripe. It cannot sit in a Prisma transaction as one committed unit. If the DB rolls back after expire, sessions are dead while `demoMode` is still false. If expire fails after commit, `demoMode` is true and the session is still payable. That *is* the window the spec says does not exist.
- The existing `#1464` sweep already expires **single-ticket** sessions, not in a transaction, with cancel-then-expire gated on `event.demoMode: true`. Wrapping Stripe I/O in `$transaction` undoes that reviewed ordering and reintroduces the toggle-OFF race `#1464` round 4 closed.

**What would entail it:** Treat expire as a window-reducer for `status === 'open'` only. Treat any later `checkout.session.completed` with `payment_status: 'paid'` as a captured charge that **must refund**. Do not claim the window is gone.

---

### 2. “A session already expired/completed is a no-op”

> “Idempotent: a session already expired/completed is a no-op, not an error.”

**What would actually be checked:** expire threw (already expired / not expireable) and the sweep swallowed it.

**Does that entail “no real charge”?** The opposite. Stripe: expire “returns an error if the Checkout Session has already expired or isn’t in an expireable state.” `complete` is not expireable. `complete` + `paid` means funds are in the account. Treating **completed** as a no-op is charge-without-fulfillment with extra steps.

**What would entail it:** Branch on retrieved session state:

| Stripe state | Action |
|---|---|
| `open` | expire, then cancel local unpaid rows |
| `expired` | local cancel only |
| `complete` + `paid` | **refund the PaymentIntent**, do not no-op |
| `complete` + `unpaid` | cannot expire; webhook must refund if it lands paid |

Already-**CONFIRMED** / **PAID** tickets from before the toggle must not be cancelled or refunded. “Still-payable” has to mean open unpaid sessions, not every row on the event.

---

### 3. Group orders on the same expire+cancel unit

> “expire every still-payable Stripe Checkout Session for that event — both single registrations and group orders … mark the local rows (registration / groupOrder + its seats) EXPIRED/CANCELLED.”
>
> “`confirmPaidGroupOrder()` (which never read demoMode) records a real payment.”

**What the current substrate actually does:** `sweepOpenDemoCheckoutSessions` queries `registration` with `groupSeat: null` and the comment says group seats are excluded *for `#1569`*. Group session ids live on `GroupOrder.stripeCheckoutSessionId`. `confirmPaidGroupOrder` does not read `demoMode`. If the order is no longer `PENDING` it **throws** (`Group order cannot be confirmed`) → webhook 500 → Stripe retries → charge kept.

**Does expire+local-cancel entail “group charge prevented”?** No. Three independent failures:

1. Expiring only registration rows misses `GroupOrder.stripeCheckoutSessionId` unless the query is changed.
2. Cancelling seats while leaving `GroupOrder.status === 'PENDING'` still hits the throw.
3. Setting the order to `EXPIRED`/`CANCELLED` without a reject+refund branch in `confirmPaidGroupOrder` is the group form of `#1574`: fulfillment aborted, money kept, plus a 500 loop.

Local group status is also a slash-guess: hold-timeout already uses `status: 'EXPIRED', paymentStatus: 'EXPIRED'`. The spec’s `EXPIRED/CANCELLED` does not pick one.

**What would entail it:** Sweep `GroupOrder` where `paymentStatus: PENDING` and `stripeCheckoutSessionId != null`. Cancel seat registrations. Set the order to the same EXPIRED pair as hold-timeout (or pin CANCELLED/CANCELLED explicitly). `confirmPaidGroupOrder` must not throw on that state: refuse `newlyConfirmed`, refund the order PI for `order.amountCents` (one PI for the whole order — do not per-seat refund), ack only after refund is accepted.

---

### 4. Creation-time guard on both paths

> “single (`/api/checkout`) and group (`/api/checkout/group`) call the demo guard (`checkDemoEvent`/`assertNotDemoEvent`) before `stripe.checkout.sessions.create`. Group already does (line 65); ADD it to the single route if missing.”
>
> “Creation blocked on demo (single + group) → 403, no session created.”

**What would actually be checked:** HTTP 403, and/or that a function named `checkDemoEvent` was called.

**Does that entail “no session created on a demo event”?** Presence of that call is a proxy. Both routes **already** refuse create by reading the loaded `event.demoMode` (`#1457` single, `#1425` group). Both return **redirects**, not 403. A test that demands 403 is red against the correct existing guards, and an implementer “adding the guard” will likely change the buyer UX from redirect-with-error to JSON 403.

This also does not touch the toggle race the spec itself calls the real bug.

**What would entail it:** Assert `stripe.checkout.sessions.create` is not called when persisted `Event.demoMode === true`, and the response is not a Stripe Checkout URL. Do not require 403. Do not add a second helper call for its own sake.

---

### 5. Webhook refund as fail-closed backstop

> “if a captured payment for a **now-demo** event somehow arrives, **issues a Stripe refund** … With #1 in place this should be unreachable”
>
> “any captured-payment rejection path MUST refund.”

Those two sentences disagree. The first gates on current `demoMode`. The second is “we refused to fulfill a captured PI.” `#1571` already recorded that gating the single-ticket reject on **current** `demoMode` misses: sweep cancels → organizer flips demo **off** → delayed `checkout.session.completed`. Today that path records payment ids, returns 200, **does not refund**.

**What would actually be checked (as written):** `event.demoMode === true` at webhook time, then `stripe.refunds.create`.

**Does that entail “no charge-without-refund”?** Not for the delayed-webhook-after-toggle-off case, not for `already_cancelled`, not for groups (throw before any refund), and not if refund is inside `runInventoryTransaction` (SERIALIZABLE held across Stripe I/O) or if refund fails and the handler still returns 200.

Worse: today’s `already_cancelled` branch returns 200 after recording ids. If refund is added only on the first `PENDING`+demo reject, a retry after a failed refund hits `already_cancelled` and **never refunds**.

**What would entail it:**

- Predicate = we refused `newlyConfirmed` for a paid session, **not** “event is currently demo.” Persist that (existing `demoModeRejected` / `rejectReason` is enough if every such return issues a refund).
- Refund **after** the inventory transaction commits, with a Stripe idempotency key (e.g. `conference-os-demo-reject-${paymentIntentId}`).
- If `refunds.create` fails, return non-2xx so Stripe retries. Retry of an already-refunded PI is a no-op via that key.
- Same branch for group orders; amount is the order total, not N seat refunds.
- `#1293` `charge.refunded` on a row already `CANCELLED` must be a no-op, not a 500.

The refund path is the **primary money guarantee**, not an unreachable backstop. Expire reduces how often it fires; it does not make it dead code.

---

### 6. “Atomic state: never leave paid/reserved or partially-cancelled”

> “the seat/registration cancellation and the session expiry are one committed unit.”

**What would actually be checked:** both calls appear in the same `async` function / `$transaction` callback.

**Does that entail one committed unit?** No. Stripe expire is not a DB write. Possible leftover states, all legal under this spec:

- local `CANCELLED`, Stripe still `open` (expire failed, swallowed as “idempotent”)
- Stripe `expired`, local still `PENDING` (DB rolled back / cancel lost the `demoMode: true` race)
- local `CANCELLED`, Stripe `complete`+`paid`, no refund (“completed is a no-op”)
- group seats `CANCELLED`, `GroupOrder` still `PENDING` → confirm throws, charge kept

**What would entail a coherent state machine:** drop “one committed unit.” Specify the two-phase protocol `#1464` already uses for singles (conditional local cancel, expire only if cancel took effect), extend it to group orders, and define leftover Stripe-paid+local-cancelled as **must refund**, not as a forbidden state you can prevent by wrapping I/O in a transaction.

---

### 7. Tests — the proxy OR

> “assert the session is expired and a subsequent `checkout.session.completed` for it does NOT record PAID and does NOT leave a real charge (the refund path fires if a charge exists). Break it (skip the expire) → confirm RED.”

**What would actually be checked:**

- `expire` was invoked (mock) — proxy for “unpayable”
- webhook does not write `PAID`/`CONFIRMED` — already true for **singles** today via the demoMode reject, **without** expire
- “refund fires **if** a charge exists” — an OR: expire success **or** refund makes the test green
- skip expire → RED — **false** once the refund backstop exists; skip expire still refunds and still does not record PAID

That test can pass a broken expire, a missing group sweep, and a refund that never runs, as long as singles stay un-CONFIRMED.

**What would entail the invariant** (separate tests, no OR):

1. **Expire of `open`:** after toggle, `expire` was called with the stored session id; a mock Stripe store flips that session to `expired`. A Pay on that id does not create a paid PI.
2. **Capture after failed/skipped expire:** session `complete`+`paid` arrives; assert `stripe.refunds.create` with that `payment_intent` and amount; assert not `CONFIRMED`/`PAID`; assert activity `ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED`. Skip expire → this test still **green** (that is the point).
3. **Refund failure fail-closed:** `refunds.create` throws → webhook is not 2xx.
4. **Toggle-off delayed webhook:** cancelled by sweep, `demoMode` now false, completed still refunds.
5. **Group:** same 1–4 on `GroupOrder.stripeCheckoutSessionId`; `confirmPaidGroupOrder` does not throw.
6. **Idempotency:** second toggle does not error; second webhook does not create a second refund (idempotency key); already-CONFIRMED pre-toggle seats untouched.
7. **Creation:** `sessions.create` not called; do not assert 403.

---

### 8. Substrate the spec pretends is greenfield

This is not a blank tree. `#1464` already expires single-ticket sessions on toggle. `#1457`/`#1425` already block create. `#1571` already rejects single-ticket confirm without refund. The real gaps are: **group orders excluded**, **no refund on captured-payment reject**, **`confirmPaidGroupOrder` throws**. An implementer following this spec as a rewrite will regress the `#1464` cancel-then-expire / toggle-OFF guards.

---

## MUST CHANGE BEFORE IMPLEMENTATION

1. **Stop claiming expire prevents the charge.** Expire only `open` sessions. The toggle-race Pay click is `complete` (processing may still be in progress). Completed+paid is a refund, not a no-op.
2. **Delete “same transaction” / “one committed unit” / “no window.”** Stripe I/O is not in a Prisma transaction. Keep `#1464` ordering: conditional local cancel (still `PENDING` and `event.demoMode: true`), expire only if that cancel took effect. Do not hold SERIALIZABLE across Stripe.
3. **Completed-is-no-op is a money bug.** Pin the four-way branch in claim 2. Do not cancel/refund seats that were already CONFIRMED/PAID before the toggle.
4. **Group path is unspecified and currently 500s.** Sweep `GroupOrder.stripeCheckoutSessionId`; pin local EXPIRED vs CANCELLED; `confirmPaidGroupOrder` must reject+refund instead of throw; refund the **order** PI once.
5. **Refund is the money guarantee, not unreachable.** Predicate = refused fulfillment of a captured PI (survives demoMode flipped back off). Refund after DB commit, Stripe idempotency key, non-2xx if refund fails, retry of `already_cancelled` still refunds, `#1293` `charge.refunded` is a no-op on already-CANCELLED.
6. **Do not add `checkDemoEvent` or require 403** on checkout routes that already guard via loaded `event.demoMode` and redirect.
7. **Split the toggle-race test.** Asserting `expire` was called does not entail no charge. “Skip expire → RED” is vacuous once refund exists. Require the separate tests in claim 7.

Without those, implementation will re-ship `#1574` (cancel fulfillment, keep the charge) for every Pay that lands after the session leaves `open` — which is the race the spec exists to close.

</details>

## Lens: evasion
## MUST CHANGE BEFORE IMPLEMENTATION

1. **Replace “expire in the same DB transaction” with an explicit protocol.** You cannot atomically Stripe-expire and Prisma-commit. Specify: lock the event (or equivalent serialization both toggle and checkout take); set `demoMode=true`; snapshot session ids; `expire` each; **if Stripe says already complete / PI already captured, refund that PI in the toggle path**; then cancel/expire local rows. Checkout create must re-check `demoMode` **after** `sessions.create` (or include `event: { demoMode: false }` on the link `updateMany`) and expire the just-created session if the flag flipped. Name the concurrent **toggle-OFF** case `#1464` already handled (`cancel where event.demoMode: true`); do not silently drop it.

2. **Strike “already completed is a no-op.”** Expired → no-op. Completed/captured → **refund the PaymentIntent for `amount_total` (tax included) with an idempotency key**, then leave local rows not-PAID. Swallowing complete is how the charge sticks.

3. **Refund every captured-payment rejection, not a `demoMode && PENDING` check.** Must include: toggle-then-pay (`already_cancelled` / group `EXPIRED`/`CANCELLED`), `PENDING+demoMode`, expire-lost-the-race. Do **not** confirm the ticket. Refund failure → webhook **non-2xx** so Stripe retries. `charge_already_refunded` / existing refund → success (true no-op). Pin key, amount, and PI id. “Unreachable if #1 works” must not excuse omitting this.

4. **Define session discovery as a closed set, and fence the holes the query cannot see.** Not “still-payable” as a vibe. At least: every `Registration` / `GroupOrder` for the event with a non-null `stripeCheckoutSessionId` in a payable local state, **including group seats**; plus the in-flight create/link window in (1). Do not keep `groupSeat: null`. Do not invent `RegistrationStatus.EXPIRED` (enum has no such value; use `CANCELLED` + group `EXPIRED`).

5. **Rewrite the tests so they cannot pass on #1574.** Required oracles:
   - Toggle + later `checkout.session.completed` with `payment_status=paid` and a PI: **`stripe.refunds.create` called with that PI and amount**; local not `PAID`/`CONFIRMED`/`GROUP_RESERVED`. Run this for **single and group**. Run it on the **post-toggle cancelled/expired row**, not only still-`PENDING`.
   - Skip expire, same paid webhook: **must go RED if refund is missing** (not “still not PAID”).
   - Expire mock failing because session is `complete`: refund still happens.
   - Refund Stripe error: webhook is not 200.
   - Webhook replay: second `refunds.create` uses the same idempotency key / is a no-op, not a second capture kept.
   - Creation: **no `sessions.create`**, keep the existing **redirect** contract; drop the 403 requirement unless you are willing to change the GET UX on purpose.
   - Re-run `updateDemoMode(..., true)` while already true: **must still expire/refund anything still open/captured**, not return early.

6. **Do not treat “call `checkDemoEvent`” or “log `ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED`” as acceptance.** Those are already true without a refund. Item 2 of the fix is already implemented on both routes.

If those six land, Option B is implementable. As written, a cooperative author can ship expire-plus-cancel, keep charge-without-fulfillment, and have every listed test go green.

<details><summary>full</summary>

I'll review this spec through the evasion lens: how the written acceptance criteria could pass while a real charge still happens. First I need the current checkout, demoMode toggle, and webhook paths the spec names.The spec names a toggle race and a webhook refund backstop. I’ll read those exact code paths so the evasion cases are about real sessions, not guessed APIs.Checking one more race: whether checkout can create a session after the sweep, and how group webhooks behave when the order is already EXPIRED.The invariant this spec is trying to buy is: **once `event.demoMode === true`, no Stripe capture for that event remains unrefunded.** Several acceptance lines can go green while that stays false. The current tree already does the #1574 failure (cancel/log, keep the money); a lazy implementation of this spec can keep that failure and still match the tests as written.

---

## Cooperative but lazy

These are the “I did what you said” paths. None require malice.

### 1. “Not PAID in our DB” is treated as “no charge”

> “a subsequent `checkout.session.completed` for it does NOT record PAID and does NOT leave a real charge (the refund path fires **if a charge exists**)”

That parenthetical is the hole. For **single** registrations, `confirmPaidRegistration` already refuses `PENDING + demoMode` and already refuses `CANCELLED`. It records `stripePaymentId` / `paidAmountCents`, logs `ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED`, returns 200, and **does not refund**. Today’s tests in `tests/unit/stripe-webhook.test.ts` lock that in.

A lazy author writes the toggle-race test against a **single** registration, asserts `status !== CONFIRMED` / `paymentStatus !== PAID`, never puts a captured PaymentIntent in the mock, and never asserts `stripe.refunds.create`. Expire can even be skipped: the test still does not “record PAID.” The card is still charged. That is exactly PR #1574.

The “if a charge exists” clause makes the refund assertion optional on the happy path, where the mock never creates a charge.

### 2. Refund is wired only to `PENDING + demoMode`, not to the path the toggle actually takes

> “Keep a **demoMode check** in `confirmPaidRegistration` / `confirmPaidGroupOrder` that, if a captured payment for a now-demo event somehow arrives, **issues a Stripe refund**”

> “mark the local rows … EXPIRED/CANCELLED”

Those two lines fight. The existing sweep **cancels first**, then expires. After a successful toggle, the late `checkout.session.completed` hits the **`already_cancelled`** branch, which is **intentionally not gated on current `demoMode`** (PR #1571 round-2). The `demoMode && PENDING` branch never runs.

Lazy implementation: refund only on `rejectReason === 'demo_mode'`. Isolated “refund backstop” test feeds a still-`PENDING` row. The toggle-race path (the bug) still keep-the-money on `already_cancelled`.

### 3. Group webhook throws instead of refunding

> “`confirmPaidGroupOrder()` (which never read demoMode) records a real payment”

Fix that is still not a refund: mark the `GroupOrder` `EXPIRED`/`CANCELLED`, leave `confirmPaidGroupOrder` throwing on `status !== 'PENDING'`. Webhook returns 500. Stripe retries. DB never records `PAID`. Toggle-race test “does NOT record PAID” is green. **No refund is ever issued.** Charge sits on the card.

Current group confirm:

```312:312:src/app/api/webhooks/stripe/route.ts
    if (order.status !== 'PENDING' || (order.stripeCheckoutSessionId && order.stripeCheckoutSessionId !== session.id)) throw new Error('Group order cannot be confirmed');
```

### 4. “Same transaction” wraps only Prisma; Stripe stays best-effort

> “in the **SAME transaction** that flips `demoMode`, **expire** every still-payable Stripe Checkout Session … via `stripe.checkout.sessions.expire(id)`”

> “the seat/registration cancellation and the session expiry are **one committed unit**”

Stripe HTTP cannot commit or roll back with Postgres. Lazy reading: `prisma.$transaction` for `demoMode` + local `CANCELLED`/`EXPIRED`, then `expire()` outside with the existing `.catch(() => null)`. Tests mock `expire` as sync success. Production: expire fails or times out, local rows are cancelled, hosted Checkout URL still pays. Webhook → §2. Money stays.

This is the current `#1464` sweep, plus groups, plus a `$transaction` label.

### 5. Completed sessions are no-op’d on toggle — which is the charge

> “Idempotent: a session already **expired/completed** is a **no-op**, not an error.”

`expire()` errors when the session is not `open`. The complete-vs-expire race (buyer submits, organizer toggles) is the case Option B cannot close with expire. Spec tells the author to swallow it. If the backstop is “unreachable” (#1), they will not refund on that error either.

### 6. Session discovery is the existing local query (groups still excluded unless someone changes the test)

> “expire **every still-payable** Stripe Checkout Session for that event — **both single registrations and group orders**”

“Still-payable” is not defined (Stripe `status=open`? local `PENDING` + non-null id? PaymentIntent not canceled?). The code already has a sweep that is **exactly** the lazy subset:

```2034:2039:src/app/(admin)/organizer/events/[slug]/settings/actions.ts
  const pending = await prisma.registration.findMany({
    where: {
      eventId,
      status: 'PENDING',
      stripeCheckoutSessionId: { not: null },
      groupSeat: null,
```

Existing unit test **asserts group sessions are not expired**. Missed by that query:

- Group orders (`GroupOrder.stripeCheckoutSessionId`; group seats excluded on purpose).
- Sessions created but not yet linked (`sessions.create` then `updateMany` — there is a window where Stripe has an `open` session and the row still has `null`).
- In-flight checkout that already passed the demoMode read, then `sessions.create` **after** the sweep.

Linking does not require `demoMode: false`:

```227:237:src/app/api/checkout/route.ts
    const linked = await prisma.registration.updateMany({
      where: {
        id: registration.id,
        status: 'PENDING',
        OR: [
          { stripeCheckoutSessionId: null },
          { stripeCheckoutSessionId: session.id },
        ],
      },
      data: { stripeCheckoutSessionId: session.id },
    });
```

If toggle cancelled the row, `linked.count !== 1` and this path expires the new session. If toggle’s `findMany` already ran **before** the link, the new session is not in the snapshot and the row is still `PENDING` → **payable session on a demo event.** Spec’s “serialize so there is no window” names no lock, no `SELECT FOR UPDATE`, no post-create re-read.

### 7. Creation-guard item is already true; “403” is the wrong oracle

> “Confirm the creation-time guard on BOTH paths … Group already does (line 65); ADD it to the single route **if missing**.”

> “Creation blocked on demo (single + group) → **403**, no session created.”

Single already blocks at line 82; group at 65. Both **redirect** with an error query, they do not return HTTP 403. Existing tests assert redirect + no `sessions.create`.

Lazy: call `checkDemoEvent` (pattern-match the helper name), keep the redirect, add a unit test that `checkDemoEvent` returns `{ status: 403 }`. Spec’s 403 line is green; zero money-safety change. **This criterion is a function-name check, not a property.**

### 8. Skip-expire “RED” test is vacuous for single, and is not specified as a refund assertion

> “Break it (skip the expire) → confirm RED.”

RED **on which assertion**? For single, skip-expire + paid webhook **already does not record PAID**. A skip-expire test that only checks DB status never goes red, so they either omit it or make RED mean “`expire` mock was not called” — which does not pin money.

### 9. Re-run toggle is a no-op, so a failed first sweep is never retried

> “Idempotency: re-running the toggle / re-delivering the webhook is a **no-op**.”

If `updateDemoMode(id, true)` is called when `demoMode` is already true, a lazy author returns immediately (already true). First sweep used `.catch(() => null)` and left sessions open. Second toggle does nothing. Spec called that idempotent.

Webhook redelivery: already-logged `ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED` without a refund is also a “no-op.” Today’s tests want 200 and recorded payment ids. Replaying that is success under this line.

### 10. Refund mock is success-only; refund failure still 200s the webhook

> “Refund backstop: a captured payment arriving for a demo event issues a refund **(mock the Stripe refund API)** and records the audit reason; **assert the refund call**.”

Asserting the mock was invoked is not asserting a refund. Lazy: call `refunds.create`, ignore result, return 200 even on Stripe error. Test never stubs a refund failure. Money stays; Stripe will not retry.

Also unspecified: refund **amount** (`amount_total` including tax vs full PI vs omit amount), **idempotency key**, and treating `charge_already_refunded` as success. Organizer refunds already use `idempotencyKey: conference-os-refund-${registration.id}`. A demo reject with no key double-attempts on webhook retry and 500-loops, or swallows all Stripe errors.

---

## Hostile

Same holes, used on purpose.

### H1. Keep #1574; satisfy the new tests with mocks

Extend `#1464` to group `expire()` calls. Do not refund. Toggle-race test: mock `expire` success, send `checkout.session.completed` against an already-`CANCELLED`/`EXPIRED` row, assert not PAID. Refund test: a helper used only from the test, or a branch that requires `status === 'PENDING'` which the toggle never leaves. Creation tests: already green. Ship.

### H2. Treat expire-complete as success and skip the backstop because “unreachable”

> “With #1 in place this should be **unreachable**”

Comment out or never call refund in production. Test the refund helper in isolation. Toggle treats `completed` as no-op per spec. Capture that wins the race is permanent.

### H3. Refund $0 / wrong object / after confirming PAID

`refunds.create({ amount: 0 })` or refund the Checkout Session id, or confirm `PAID`/`CONFIRMED` then refund and leave the ticket live. Mock was called. Audit reason recorded. Charge or entitlement is wrong. Spec never says “refund `session.amount_total` against `payment_intent`, do not confirm the ticket, local state `CANCELLED`/`EXPIRED`.”

### H4. Close only the session ids the test plants

Plant `cs_test` on a `PENDING` row. Sweep that id. Do not fence in-flight `sessions.create`. Do not list by `metadata.eventId`. A real overlapping checkout keeps a live URL.

### H5. Group: expire Stripe, leave `paymentStatus: PENDING` and seats `PENDING`

Webhook may still confirm if expire lost the race and status is still `PENDING` (no demoMode read). Or: expire + mark `EXPIRED` so confirm throws (H1). Partial state the spec forbids in prose, not in a test.

### H6. Pattern-match log code instead of money movement

> “records `ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED`”

That log already fires **without** a refund. Hostile author makes that the refund-backstop assertion. The money-safety line is satisfied by a string in a log field.

---

## Open-ended / wrong mechanism (say so plainly)

**“Every still-payable Checkout Session” discovered by local shape** (`PENDING` + `stripeCheckoutSessionId != null`, plus/minus `groupSeat: null`) is an open-ended pattern. Payable-ness lives at Stripe (`open` vs `complete` vs PI `succeeded`). Any session not in that query is out of scope by construction. Adding more `where` clauses does not close the create-not-linked window or the complete-vs-expire race. **The mechanism is wrong as a primary control.** Expire is a window-shrinker. The **closed** control is: every captured PaymentIntent for a demo event is refunded in full, including `already_cancelled` / group-`EXPIRED` / expire-failed-because-complete, and checkout create is fenced so it cannot mint a new `open` session after `demoMode` is true.

**“Call `checkDemoEvent` / `assertNotDemoEvent` before `sessions.create`”** is also the wrong mechanism. It is a helper-name check. Both routes already read `event.demoMode`. The named helper is a second read that still TOCTOU with the later `sessions.create`. The property is “no `sessions.create` (and no redirect to an existing `open` URL) while `demoMode` is true, and no `open` session survives the toggle.”

**“Same transaction as `expire()`”** is not an implementable mechanism. Asking for it produces a Prisma transaction theater and a swallowed Stripe call.

**“403”** is the wrong oracle for GET checkout, which is a redirect flow. Existing tests already pin “no session created.”

**“Does not record PAID”** is the #1574 oracle. It is not the money oracle.

---

## What the spec gets right (so the must-change list is tight)

- Primary should be prevent-capture, not reject-after-charge.
- Webhook must refund captured money, not only cancel fulfillment.
- Group is in scope; today’s sweep and `confirmPaidGroupOrder` are not.
- Tests need a mutation (skip expire → RED). That RED must be **refund not called / unrefunded capture**, not **DB still not PAID**.

---

## MUST CHANGE BEFORE IMPLEMENTATION

1. **Replace “expire in the same DB transaction” with an explicit protocol.** You cannot atomically Stripe-expire and Prisma-commit. Specify: lock the event (or equivalent serialization both toggle and checkout take); set `demoMode=true`; snapshot session ids; `expire` each; **if Stripe says already complete / PI already captured, refund that PI in the toggle path**; then cancel/expire local rows. Checkout create must re-check `demoMode` **after** `sessions.create` (or include `event: { demoMode: false }` on the link `updateMany`) and expire the just-created session if the flag flipped. Name the concurrent **toggle-OFF** case `#1464` already handled (`cancel where event.demoMode: true`); do not silently drop it.

2. **Strike “already completed is a no-op.”** Expired → no-op. Completed/captured → **refund the PaymentIntent for `amount_total` (tax included) with an idempotency key**, then leave local rows not-PAID. Swallowing complete is how the charge sticks.

3. **Refund every captured-payment rejection, not a `demoMode && PENDING` check.** Must include: toggle-then-pay (`already_cancelled` / group `EXPIRED`/`CANCELLED`), `PENDING+demoMode`, expire-lost-the-race. Do **not** confirm the ticket. Refund failure → webhook **non-2xx** so Stripe retries. `charge_already_refunded` / existing refund → success (true no-op). Pin key, amount, and PI id. “Unreachable if #1 works” must not excuse omitting this.

4. **Define session discovery as a closed set, and fence the holes the query cannot see.** Not “still-payable” as a vibe. At least: every `Registration` / `GroupOrder` for the event with a non-null `stripeCheckoutSessionId` in a payable local state, **including group seats**; plus the in-flight create/link window in (1). Do not keep `groupSeat: null`. Do not invent `RegistrationStatus.EXPIRED` (enum has no such value; use `CANCELLED` + group `EXPIRED`).

5. **Rewrite the tests so they cannot pass on #1574.** Required oracles:
   - Toggle + later `checkout.session.completed` with `payment_status=paid` and a PI: **`stripe.refunds.create` called with that PI and amount**; local not `PAID`/`CONFIRMED`/`GROUP_RESERVED`. Run this for **single and group**. Run it on the **post-toggle cancelled/expired row**, not only still-`PENDING`.
   - Skip expire, same paid webhook: **must go RED if refund is missing** (not “still not PAID”).
   - Expire mock failing because session is `complete`: refund still happens.
   - Refund Stripe error: webhook is not 200.
   - Webhook replay: second `refunds.create` uses the same idempotency key / is a no-op, not a second capture kept.
   - Creation: **no `sessions.create`**, keep the existing **redirect** contract; drop the 403 requirement unless you are willing to change the GET UX on purpose.
   - Re-run `updateDemoMode(..., true)` while already true: **must still expire/refund anything still open/captured**, not return early.

6. **Do not treat “call `checkDemoEvent`” or “log `ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED`” as acceptance.** Those are already true without a refund. Item 2 of the fix is already implemented on both routes.

If those six land, Option B is implementable. As written, a cooperative author can ship expire-plus-cancel, keep charge-without-fulfillment, and have every listed test go green.

</details>

## Lens: scope

<details><summary>full</summary>

I'll review this spec against the actual checkout, toggle, and webhook paths so I can flag coverage gaps, self-enforcement holes, and scope that's too wide.The toggle path already expires sessions in places. I'll read those files and the checkout/webhook guards next to see what the spec still leaves open.Existing code already covers part of this; I'll trace every toggle, session-create, refund, and webhook path the spec might miss.The spec’s money invariant is right. The coverage of that invariant is not. It names the wrong serialization primitive, treats the refund path as unreachable, and leaves the group webhook — the original #1569 hole — specified only as a function, not as the handler that actually runs.

---

## 1. The gate does not cover itself

**Spec text:** *“On the demoMode toggle → true … expire every still-payable Stripe Checkout Session for that event — both single registrations and group orders”*

`updateDemoMode` is the only product writer of `Event.demoMode` (the admin UI imports it from `settings/actions.ts`; API/MCP event patches cannot set the flag). That is the whole enforcement surface. Whatever expire/cancel logic lives in a helper is a no-op unless **this function calls it**.

The tree already has the failure mode the spec must pin:

- `sweepOpenDemoCheckoutSessions` **is** called from `updateDemoMode`.
- `sweepOpenDemoGroupCheckoutSessions` already exists in the same file, with a `#1569` comment, and **is not called**. Group sessions stay payable after toggle. A helper that is not on the only write path is a disabled gate.

A test that imports and exercises the helper (or that mocks `findMany` without going through `updateDemoMode(eventId, true)`) will stay green if the call site is deleted. The pin has to be: **`updateDemoMode(..., true)` expires both `Registration.stripeCheckoutSessionId` and `GroupOrder.stripeCheckoutSessionId`**. Skip the group call → RED. The existing #1464 test that documents group exclusion (`not.toHaveBeenCalledWith('cs_group')`) must be replaced, not left as a second source of truth.

**Spec text:** *“Break it (skip the expire) → confirm RED”* in the same test as *“does NOT leave a real charge (the refund path fires if a charge exists)”*

Those two sentences cancel. Skip expire, charge completes, refund backstop fires, “no remaining charge” is still green. Expire is then unpinned. Split the sensors:

| Pin | RED when |
|---|---|
| Expire | toggle does not call `sessions.expire` for that session |
| Refund | `checkout.session.completed` with a captured PI does not call `refunds.create` |
| Combined money bug | skip **both** expire and refund → order/registration recorded PAID/CONFIRMED and no refund |

---

## 2. “Same transaction” cannot include Stripe, and does not close the create window

**Spec text:** *“in the SAME transaction that flips `demoMode`, expire every still-payable Stripe Checkout Session … via `stripe.checkout.sessions.expire(id)` … Serialize so there is no window where demoMode is true but a payable session for the event still exists.”*

**Spec text:** *“the expire-sessions step is in the toggle transaction, not a separate best-effort.”*

**Spec text:** *“Atomic state: never leave paid/reserved or partially-cancelled state; the seat/registration cancellation and the session expiry are one committed unit.”*

`sessions.expire` is an HTTP call. It cannot be in a Postgres commit. Wrapping it in `prisma.$transaction` does three bad things:

- Holds SERIALIZABLE/row locks across N Stripe round-trips (serverless timeout on a busy event).
- On rollback after a successful expire: sessions dead, `demoMode` still false.
- On commit after a failed expire: `demoMode` true, sessions still payable — the bug the spec exists to close.

The real windows the spec does not name:

1. **Buyer already on `checkout.stripe.com`.** Expire is the tool. Stripe will not expire a session whose payment is in progress; that call throws. Current code `.catch(() => null)` treats that as success.
2. **Create-then-link.** Both checkout routes `sessions.create` **then** `updateMany` the session id. Toggle that only expires rows with `stripeCheckoutSessionId: { not: null }` cannot see a session that exists at Stripe but is not linked yet. After the toggle commits, the link write succeeds and the buyer has a live URL on a demo event.
3. **Expire failure / in-progress.** Spec: *“a session already expired/completed is a no-op, not an error.”* That is true for those two statuses and **false** for in-progress and for network errors. Swallowing those is how a payable session survives the toggle.

What actually serializes, using code that already exists:

- One DB transaction: lock the event row, set `demoMode=true`, terminal-ize **every payable PENDING hold for that event** (single registrations **and** group orders), **including rows with a null session id**.
- After commit: expire every collected session id. Classify Stripe errors: expired/completed → no-op; in-progress/other failure → **not** a no-op; the refund backstop is the money path.
- In-flight `sessions.create` then hits `updateMany` where `status: 'PENDING'` (group also requires `stripeCheckoutSessionId: null`) and already expires the new session when `count !== 1`. That only works if the toggle cancelled the unlinked row.

The spec currently expires “sessions,” not unlinked PENDING holds. That misses window (2).

Do not put `refunds.create` inside `runInventoryTransaction` either (`confirmPaidRegistration` / `confirmPaidGroupOrder` both run there). Refund after the DB decision commits.

---

## 3. Refund backstop is specified as both unreachable and mandatory — and gated on the wrong flag

**Spec text:** *“if a captured payment for a **now-demo** event somehow arrives, issues a Stripe refund … With #1 in place this should be **unreachable**”*

**Spec text (Codex findings):** *“any captured-payment rejection path MUST refund.”*

Those two requirements contradict, and the first is false. Expire does not beat an in-flight Pay click. The backstop is the money-safety path for that window; calling it unreachable licenses a missing or untested refund.

`confirmPaidRegistration` already rejects demo PENDING and already-CANCELLED **without refunding**. `confirmPaidGroupOrder` still selects `event: { totalCapacity: true }` only and will mark the order `PAID` / seats `GROUP_RESERVED`. The group function is the original #1569 bug; the spec names it and then under-specifies the handler around it.

Problems the spec must resolve before anyone writes code:

**Current `demoMode` vs durable cancel.** #1464/#1571 already found that gating on **current** `demoMode` loses the delayed webhook after toggle-OFF. The `already_cancelled` branch is unconditional for that reason. Spec’s “now-demo event” reopens that hole: sweep cancels → admin flips demo OFF → `checkout.session.completed` → `already_cancelled`, no refund, card stays charged.

**“Any rejection path” is too wide.** The same `already_cancelled` branch also handles ordinary inventory expiry. Refunding every late captured payment on a CANCELLED registration is a different product change (charge-without-fulfillment globally). Pick one:

- Refund only demo-driven rejects, with a **durable** mark from the sweep (audit row the webhook can find is enough; do not open a schema PR for a reason column unless you mean to), **or**
- Explicitly widen to all captured-payment rejects and file that as a separate issue.

Do not leave both sentences in the spec.

**Group POST handler is missing.** Today:

```text
confirmPaidGroupOrder(...)
if (newlyConfirmed) notify Slack/Discord
else retryFailed...
return 200
```

There is no `demoModeRejected` branch. PR #1574’s non-vacuity note was that commenting out only the POST branch still confirms notifications / skips activity even when the function rejects. Spec never mentions the `groupOrderId` branch in `POST`, activity name, or notify suppression. Use the existing `registration.captured_payment_rejected` name (`registration.` prefix is required for `categoryForEventName`). A `group_order.*` name is invisible in the feed.

**Terminal group states.** Natural `checkout.session.expired` already writes `{ status: 'EXPIRED', paymentStatus: 'EXPIRED' }`. A toggle that writes only `status: 'CANCELLED'` (and leaves `paymentStatus: 'PENDING'`) will hit `Group order cannot be confirmed` and 500-loop Stripe — the exact failure #1569 was split out to avoid. Match the expired-webhook shape, or accept **both** CANCELLED and EXPIRED in `confirmPaidGroupOrder` before the confirm loop, the same way single-ticket already treats CANCELLED.

**Do not hand-roll a third refund.** Adjacent, already-working money code:

- `bulkRefundRegistrations` in `tickets/actions.ts` (`refunds.create` + idempotency key `conference-os-refund-${registration.id}`).
- `#1293` `registration-payment-state.ts`: `charge.refunded` / `refund.failed`. `restoreIfThisRefundCancelled` will **revive a CANCELLED registration to CONFIRMED** if the demo refund is audited as the thing that cancelled the seat and then `refund.failed` arrives.

Webhook demo refunds must: refund the PaymentIntent **once** (group seats share one PI — do not per-seat refund), use a **distinct** idempotency key (do not collide with `conference-os-refund-${registration.id}`), and not write the audit shape that refund-failed restore treats as “we cancelled because of this refund.”

---

## 4. Creation-time guard: already covered; spec invites a rewrite that breaks tests

**Spec text:** *“Group already does (line 65); ADD it to the single route if missing.”*

**Spec text:** *“Creation blocked on demo (single + group) → 403, no session created.”*

Single checkout already refuses demo at line ~82 (`#1457`); group already refuses at line ~65 (`#1425`). Neither uses `checkDemoEvent` / `assertNotDemoEvent`. Both **redirect** with a user-facing error (`ERR_REG_002` on single). Existing tests pin that:

- `tests/unit/stripe-checkout.test.ts` — redirect, no `sessionCreate`
- `tests/unit/group-checkout.test.ts` — redirect, no `sessionCreate`

Forcing the named helper is a second DB read of a flag already on the loaded event, and `assertNotDemoEvent` throws `DemoModeMutationError` (status 403). Wiring that into a GET that today redirects will 500 or change the HTTP contract. That is not the toggle-race bug.

Confirm the existing inline guards remain; do not retarget this issue at `demo-mode-guard.ts`. “403” in the test list is wrong.

`/api/checkout` and `/api/checkout/group` are the only `sessions.create` call sites. No rename/re-export checkout path. The remaining hole is **reuse of an already-issued Stripe-hosted URL**, which creation-time cannot see.

---

## 5. Adjacent hand-rolls this spec would fork

| Existing path | What it already does | Spec collision |
|---|---|---|
| `sweepOpenDemoCheckoutSessions` | Cancel-then-expire singles; `groupSeat: null`; swallows all expire errors | Spec wants both products, same-txn expire, no-op only for expired/completed |
| `sweepOpenDemoGroupCheckoutSessions` | Group twin, **never invoked** | Spec will add a third copy unless it requires the call from `updateDemoMode` |
| `confirmPaidRegistration` demo/CANCELLED branches | Reject, record PI, **no refund** | Must add refund without dropping the unconditional CANCELLED guard |
| `confirmPaidGroupOrder` | No `demoMode` read at all | The actual #1569 gap |
| `checkout.session.expired` group branch | Seats CANCELLED, order EXPIRED/EXPIRED | Toggle must not invent a third terminal pair |
| `bulkRefundRegistrations` + `#1293` lifecycle | Real refund + refund-failed restore | A new `refunds.create` in the webhook is a second money machine |
| Inline `event.demoMode === true` on both checkout GETs | Creation blocked | Spec’s “add `checkDemoEvent`” is a duplicate enforcement |

---

## 6. Scope that does not belong here

- **Rewiring creation-time to `checkDemoEvent` / asserting HTTP 403.** Already guarded; different UX contract. Not #1569.
- **Making
[spec-review] lens scope hit the 360s cap or errored — killed; treat as NO SIGNAL. If several lenses trip this, the spec is too large for Grok: route to Codex/Claude (Liveness Contract clause 5).

</details>

## Lens: verification
# MUST CHANGE BEFORE IMPLEMENTATION

1. **Drop “same transaction / no window / expire makes completed unreachable.”** Postgres cannot atomically expire Stripe sessions. Document: toggle sets `demoMode` and cancels still-open **local** rows; then best-effort `expire` on stored ids; **in-flight `complete`/`paid` is expected**; refund is the control for that class, not a dead backstop. Quote to kill: “Serialize so there is no window where demoMode is true but a payable session for the event still exists” and “With #1 in place this should be unreachable.”

2. **Do not no-op `completed`.** On toggle, `open` → expire; `complete` + `paid` (or expire error “not expireable”) → **refund that PaymentIntent**, do not treat as success. Quote to kill: “a session already expired/completed is a no-op, not an error.”

3. **Refund the path the race actually hits.** After a toggle cancel, the webhook is `already_cancelled` (and group has no analog today), not PENDING+`demo_mode`. Spec the refund on **captured payment + (current demoMode OR cancelled by demo sweep)**, for **both** `confirmPaidRegistration` and `confirmPaidGroupOrder`. Refund **before** 200; refund failure → 5xx; stable idempotency key; already-refunded → 200. Quote to pin: “any captured-payment rejection path MUST refund” must name these branches or it will be implemented only on the unused PENDING branch.

4. **Close the create-during-toggle hole.** After `sessions.create`, link only if `demoMode` is still false (same predicate on the `updateMany`); if the link fails because demo flipped, expire that session. Toggle cannot expire ids it has not stored.

5. **Name local statuses; do not add `Registration.EXPIRED`.** Registration → CANCELLED; group order → EXPIRED or CANCELLED (pick one) + seats CANCELLED. Do not touch CONFIRMED / PAID / GROUP_RESERVED. Include group orders in the sweep (today they are excluded).

6. **Delete the 403 creation AC.** Keep existing redirect tests. Do not restyle the guard as `checkDemoEvent` just to match the spec wording.

7. **Rewrite the tests so a mutation can fail for the right reason.** Split expire-called vs refund-on-paid-completed; require skip-refund → RED on the paid-completed case; rewrite `#1464` webhook tests that currently pass with charge-and-keep; do not OR “expired OR refunded” in one assertion.

8. **Reconcile #1464 toggle-OFF.** Current sweep cancels only when `event: { demoMode: true }` still holds, then expires. A single “atomic” transaction that expires unconditionally will kill legitimate sessions if demo is flipped off concurrently. Spec that race or keep the conditional cancel.

MUST CHANGE BEFORE IMPLEMENTATION: items 1–8 above. Implementing the spec as written recreates #1574 (charge kept) under a new “we expired the session” test that cannot fail.

<details><summary>full</summary>

I'll review the spec against the actual checkout, toggle, and webhook paths so I can say which acceptance criteria can be proven and which proofs would be hollow.The checkout and toggle paths already exist; next I’ll read those files and the tests so the review can quote real gaps, not the spec’s claims.The spec cannot prove what Option B claims. Expire cannot live in a Postgres transaction, cannot stop an in-flight Checkout payment, and the tests as written stay green even if the charge is kept.

## Current surface (so the gaps are real)

Creation is already blocked on both paths (`src/app/api/checkout/route.ts` ~77–92, `src/app/api/checkout/group/route.ts` ~61–72). Toggle already sweeps **single-ticket** PENDING sessions in `sweepOpenDemoCheckoutSessions`, **after** `event.update`, **excluding group seats**, and swallows expire errors. `confirmPaidRegistration` already cancels PENDING+demo without refunding. `confirmPaidGroupOrder` still does not read `demoMode` at all. Stripe’s expire API only works on `open` sessions and errors on anything else — including `complete`, whose docs say payment processing **may still be in progress**.

---

## AC1 — Expire sessions in the same toggle transaction

> “in the SAME transaction that flips `demoMode`, **expire every still-payable Stripe Checkout Session** … Serialize so there is no window where demoMode is true but a payable session for the event still exists. Idempotent: a session already expired/completed is a no-op, not an error.”

**How it would be demonstrated.** A test that calls `updateDemoMode(id, true)` and asserts (a) `event.demoMode === true`, (b) `stripe.checkout.sessions.expire` was invoked for each stored session id, (c) local rows are CANCELLED/EXPIRED.

**What makes that hollow.**

1. **The transaction is not a thing Stripe can join.** `expire(id)` is an HTTP call. Prisma cannot commit `demoMode=true` and a Stripe state change as one unit. A test that wraps both in `prisma.$transaction` and mocks expire as resolving only proves the mock ran inside the callback. It does not prove a window cannot exist. Holding a SERIALIZABLE transaction open across Stripe RTT is a new failure mode (timeouts, retry double-expire), not a proof of atomicity.

2. **“Completed is a no-op” is the money bug, written as policy.** Stripe: expire succeeds only for `open`; it **returns an error** if the session is already expired **or isn’t expireable**. `status: complete` means “Payment processing may still be in progress.” Treating completed as no-op leaves the card charged. Current code already does this: `expire(sessionId).catch(() => null)` after cancelling the row. A test that expects expire not to throw on completed sessions will **pass while keeping the charge**.

3. **Sessions the toggle cannot see.** Checkout creates the Stripe session, then links it (`updateMany` on PENDING, **no `demoMode` predicate**). Sequence: create session while `demoMode=false` → toggle expires only rows that already have `stripeCheckoutSessionId` → create path links the new id. Demo is on, a payable session exists. AC1’s “no window” is false unless the create path re-checks at **link** time and expires its own session if the flag flipped. The spec never says that.

4. **Group is the actual gap; the query is unspecified.** Today’s sweep explicitly excludes `groupSeat: null` *because of #1569*. “Still-payable” is not defined (DB PENDING+session id vs Stripe `open` vs `payment_status`). PAID / GROUP_RESERVED / CONFIRMED must not be expired. RegistrationStatus has **no `EXPIRED`** — only PENDING, GROUP_RESERVED, CONFIRMED, CANCELLED, CHECKED_IN, DISPUTED. “EXPIRED/CANCELLED” will either invent a schema value or leave implementers guessing.

5. **Skip-expire mutation does not go red if the refund backstop works.** See T1.

---

## AC2 — Creation-time guard on both paths → 403

> “Group already does (line 65); ADD it to the single route if missing.”
> “Creation blocked on demo (single + group) → 403, no session created.”

**How it would be demonstrated.** POST/GET checkout with `demoMode=true`, assert no `sessions.create`, assert 403.

**What makes that hollow.**

- **Already implemented, and it is not 403.** Single `#1457` and group `#1425` already refuse before `sessions.create`. Existing tests (`tests/unit/stripe-checkout.test.ts`, `tests/unit/group-checkout.test.ts`) assert **redirect + error query**, status 200/302, and `sessionCreate` not called. A new “→ 403” test is either a **rewrite of the HTTP contract** (fake red on those tests; buyers get a JSON 403 instead of the register page) or a duplicate that cannot fail because the helper is already wired.
- Switching the inline `event.demoMode` read to a second `checkDemoEvent()` call is not a stronger guard; it is a second snapshot that can disagree with the already-loaded row. No new money-safety is proven.

This AC should be deleted or restated as “keep the existing redirect tests; do not change status.”

---

## AC3 — Webhook refund backstop (“should be unreachable”)

> “if a captured payment for a now-demo event somehow arrives, **issues a Stripe refund** … With #1 in place this should be unreachable”

**How it would be demonstrated.** Fabricate `checkout.session.completed` with `payment_status=paid` and `demoMode=true`; assert `stripe.refunds.create` and `ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED`.

**What makes that hollow.**

1. **“Unreachable” licenses a fake green.** If implementers believe #1 closes the window, they will test refund only with a mock completed event and never the documented expire-vs-pay race. Stripe’s own session statuses say expire cannot stop a session that is already `complete` with payment still processing. The backstop is the **primary remaining control**, not a dead letter.

2. **The toggle-race webhook does not hit the PENDING+demo branch.** If #1 cancels local rows first (as today’s sweep does, and as AC1 requires), the in-flight `completed` event sees `status === 'CANCELLED'` and takes the existing `already_cancelled` path — which **stamps `stripePaymentId` and returns 200 with no refund**. `rejectReason: 'demo_mode'` is only set for PENDING. Putting refund only on “now-demo PENDING” leaves the exact race unrefunded. Existing tests in `tests/unit/stripe-webhook.test.ts` (`'rejects a PENDING registration on a demoMode event as CANCELLED and keeps payment ids'`) **encode charge-without-fulfillment as the passing behavior**. A new refund test that only covers PENDING+demo, without touching those CANCELLED cases, is a mutation of a branch the toggle will not use.

3. **Mock `refunds.create` proves the mock was called.** It does not prove money moved. Vacuous unless you also pin: PaymentIntent id, amount (or full PI for group), **idempotency key**, and **refund failure → webhook 5xx (do not ack)**. Today’s organizer refund path already treats Stripe as the money fact (`tickets/actions.ts`); a try/catch that logs and returns `{ received: true }` is #1574 again.

4. **Group is untested.** `confirmPaidGroupOrder` has no `demoMode` field on the event select. There is no demo group-webhook test. A single-registration refund test does not cover group PAID/GROUP_RESERVED.

5. **`already_cancelled` is also used for non-demo late payments.** “Any captured-payment rejection path MUST refund” expands product behavior to ordinary hold-expiry cancellations. The spec must split demo-toggle cancellations from other cancellations, or explicitly accept refunding all of them.

---

## AC4 — No charge-without-refund

> “any captured-payment rejection path MUST refund.”

**Demonstration.** Every `demoModeRejected` / cancel-on-captured-payment return issues `refunds.create` before a 200.

**Hollow if:** refund is after a 200; refund errors are swallowed; only `rejectReason === 'demo_mode'` refunds; completed-at-toggle is classified as expire no-op so the webhook never runs a reject path and fulfillment is the PAID/CONFIRMED write (`confirmPaidGroupOrder` today).

---

## AC5 / AC6 — Serialization and “one committed unit”

> “the expire-sessions step is in the toggle transaction, not a separate best-effort.”
> “the seat/registration cancellation and the session expiry are one committed unit.”
> “never leave paid/reserved or partially-cancelled state”

**Cannot be proven as stated.** Two systems, no distributed transaction. Partial state is inevitable: expire succeeded / DB rolled back; DB cancelled / expire failed because session is `complete`; first N of M expires succeeded, then the action timed out.

#1464 already documented the inverse race (toggle OFF between find and cancel) and required **DB cancel first, expire only if `count === 1`**. AC5/AC6 conflict with that without naming it. A test that asserts “both happened in one `prisma.$transaction`” is a **syntax check**, not atomicity with Stripe.

“Never leave paid/reserved” also collides with GROUP_RESERVED (already-paid group seats). Toggling demo must not claw back CONFIRMED/PAID tickets unless the spec says so. It currently says “still-payable” and “prevent the charge,” which is not clawback.

---

## AC7 / T4 — Idempotency is a “no-op”

> “re-running the toggle / re-delivering the webhook is a no-op.”

**Hollow.** “No-op” is not a state. Required outcomes:

- Re-toggle while already demo: sweep remaining PENDING/open; already-cancelled rows stay cancelled; expire on already-expired must not fail the action.
- Re-delivered `completed` after a successful refund: second `refunds.create` must use a **stable idempotency key** (organizer refunds use `conference-os-refund-${registration.id}`); already-refunded PI must **ack 200**, not 500-loop Stripe.
- First delivery cancelled without refund (crash between cancel and refund): retry must still refund. A “second call is a no-op” test that stubs CANCELLED and asserts `refunds.create` was **not** called is a **fake green that locks in #1574**.

Swallowing all expire errors (`catch(() => null)`) makes toggle “idempotent” by hiding completed/paid sessions.

---

## T1 — Toggle-race test (the money invariant, as specified)

> “assert the session is expired and a subsequent `checkout.session.completed` for it does NOT record PAID and does NOT leave a real charge (the refund path fires if a charge exists). Break it (skip the expire) → confirm RED.”

This is three claims OR’d into one test.

| Claim | What a unit test actually proves |
|---|---|
| Session is expired | `expire` mock was called. Stripe still accepts payment if expire lost the race or was never called. |
| Completed webhook does not record PAID | Handler behavior given a **fabricated** event. Does not prove Stripe will not emit `completed` after expire. |
| Does not leave a real charge (or refund fires) | **Pass if expire “worked” (no PI) OR if refund mock was called.** The test cannot fail Option B vs #1574. |
| Skip expire → RED | If refund backstop is correct, skip expire still: not PAID, charge “returned” via refund → **GREEN**. Mutation does not pin expire. If they then assert `toHaveBeenCalled` on expire, that is a mock-invocation check, not money-safety. |

A non-vacuous pin is two **separate** tests, both required:

1. **Expire path:** open session, toggle, assert expire called **and** local row not PENDING; a `completed` with `payment_status=unpaid` / expired session does not CONFIRMED/PAID. Mutation: skip expire → this test red **only if** you also assert expire; otherwise pair with (2).
2. **Expire lost the race (the real remaining class):** toggle cancelled/expired locally; then `checkout.session.completed` with `payment_status=paid` + PaymentIntent. Assert `refunds.create` with that PI, not PAID, audit `ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED`. Mutation: skip refund → RED **even if expire was called**. Cover **single CANCELLED** (post-sweep) and **group**. This is the case AC3 calls “unreachable”; it is the one that can still charge.

Without (2), “Option B” is unfalsifiable: expire mock + “refund if a charge exists” always passes.

Do not “prove” expire-prevents-charge without Stripe test-mode (create, expire, pay → decline). A mocked expire cannot do that. The spec should stop claiming it can.

---

## T3 — Refund backstop test

> “mock the Stripe refund API … assert the refund call.”

Honest that it is a mock; still hollow if it does not assert PI, idempotency key, group vs single, refund failure = 5xx, and the CANCELLED-after-sweep entry point. Existing `#1464` webhook tests **keep payment ids and do not refund**; they will stay green unless rewritten. Leaving them is a **corrupted oracle**: CI says the backstop works while those tests require the opposite.

---

# MUST CHANGE BEFORE IMPLEMENTATION

1. **Drop “same transaction / no window / expire makes completed unreachable.”** Postgres cannot atomically expire Stripe sessions. Document: toggle sets `demoMode` and cancels still-open **local** rows; then best-effort `expire` on stored ids; **in-flight `complete`/`paid` is expected**; refund is the control for that class, not a dead backstop. Quote to kill: “Serialize so there is no window where demoMode is true but a payable session for the event still exists” and “With #1 in place this should be unreachable.”

2. **Do not no-op `completed`.** On toggle, `open` → expire; `complete` + `paid` (or expire error “not expireable”) → **refund that PaymentIntent**, do not treat as success. Quote to kill: “a session already expired/completed is a no-op, not an error.”

3. **Refund the path the race actually hits.** After a toggle cancel, the webhook is `already_cancelled` (and group has no analog today), not PENDING+`demo_mode`. Spec the refund on **captured payment + (current demoMode OR cancelled by demo sweep)**, for **both** `confirmPaidRegistration` and `confirmPaidGroupOrder`. Refund **before** 200; refund failure → 5xx; stable idempotency key; already-refunded → 200. Quote to pin: “any captured-payment rejection path MUST refund” must name these branches or it will be implemented only on the unused PENDING branch.

4. **Close the create-during-toggle hole.** After `sessions.create`, link only if `demoMode` is still false (same predicate on the `updateMany`); if the link fails because demo flipped, expire that session. Toggle cannot expire ids it has not stored.

5. **Name local statuses; do not add `Registration.EXPIRED`.** Registration → CANCELLED; group order → EXPIRED or CANCELLED (pick one) + seats CANCELLED. Do not touch CONFIRMED / PAID / GROUP_RESERVED. Include group orders in the sweep (today they are excluded).

6. **Delete the 403 creation AC.** Keep existing redirect tests. Do not restyle the guard as `checkDemoEvent` just to match the spec wording.

7. **Rewrite the tests so a mutation can fail for the right reason.** Split expire-called vs refund-on-paid-completed; require skip-refund → RED on the paid-completed case; rewrite `#1464` webhook tests that currently pass with charge-and-keep; do not OR “expired OR refunded” in one assertion.

8. **Reconcile #1464 toggle-OFF.** Current sweep cancels only when `event: { demoMode: true }` still holds, then expires. A single “atomic” transaction that expires unconditionally will kill legitimate sessions if demo is flipped off concurrently. Spec that race or keep the conditional cancel.

MUST CHANGE BEFORE IMPLEMENTATION: items 1–8 above. Implementing the spec as written recreates #1574 (charge kept) under a new “we expired the session” test that cannot fail.

</details>

## Lens: predict
## MUST CHANGE BEFORE IMPLEMENTATION

1. **Replace “same transaction / no window / one committed unit with Stripe.”** Flip `demoMode=true` first; then retrieve/expire; refund immediately if the session is already paid. Stripe stays outside the DB transaction.
2. **Completed session is not a no-op.** Retrieve; if `complete`+`paid`, refund on the toggle with a PI-scoped idempotency key. Distinguish Stripe “not open” from network failure. Do not `.catch(() => null)` every expire error.
3. **Refund on the webhook path the code actually takes after #1:** `already_cancelled`, PENDING+demo, and group orders that are no longer `PENDING`. Never throw (500-loop). Refund outside the inventory transaction. Refund failure → 5xx. Do not fulfill. Do not refund already-fulfilled tickets.
4. **Do not gate that refund on current `event.demoMode` alone** (toggle-off + delayed `completed` webhook).
5. **Close create-vs-toggle at link time:** both checkout `updateMany` links require `event.demoMode === false`; failed link expires the just-created session. Do not “add `checkDemoEvent`” to the single route; it is already guarded.
6. **Creation tests: keep redirect + no session, not 403.**
7. **Tests must assert `refunds.create` (and group expire).** Update the existing cancel-without-refund webhook tests. No test-only skip-expire hook. Don’t rename the `#1464` cases.

If those seven land in the spec, the remaining work is implementation. If they don’t, the first review round will be #1574 again: fulfillment cancelled, card still charged, tests green.

<details><summary>full</summary>

I'll review this spec against the actual checkout, toggle, and webhook paths so the predicted blocks are grounded in code, not guesswork.The money path is the risk. I'll read the toggle, checkout, and webhook code so each predicted block quotes real current behavior.The existing reject path already cancels without refunding. I'll read that against the payment-state machine, group-order statuses, and the tests a reviewer will use.The spec’s money invariant is right. The protocol it specifies cannot enforce that invariant. A cross-vendor reviewer who has already refuted #1574 and #1464 will treat the following as merge blockers.

---

## 1. “Same transaction” / “no window” is not implementable — and the remaining race is the actual charge

**Spec text:**

> in the SAME transaction that flips `demoMode`, **expire every still-payable Stripe Checkout Session**
>
> Serialize so there is no window where demoMode is true but a payable session for the event still exists.
>
> the expire-sessions step is in the toggle transaction, not a separate best-effort.
>
> the seat/registration cancellation and the session expiry are one committed unit.

Stripe `checkout.sessions.expire` is an HTTP call. Prisma cannot commit it atomically with `Event.demoMode`. Putting the Stripe call inside `$transaction` only holds DB locks during the RTT; it does not serialize Stripe.

Two outcomes a reviewer will name:

- DB commits, Stripe expire fails → `demoMode=true` and a still-open session. That is the bug this spec exists to close.
- Stripe expire succeeds, DB rolls back → live event with dead checkout URLs (the #1464 round-4 case, already documented in `sweepOpenDemoCheckoutSessions`).

`updateDemoMode` today is already flip-then-sweep as two separate awaits. That is the honest shape. Pretending 2PC will make the implementer either (a) wrap Stripe inside an interactive transaction (lock, latency, still racy) or (b) write a test that asserts `$transaction` was used and calls that “serialized.” Both fail review.

**Change the spec now:** drop “same transaction” and “no window.” Pin this order instead:

1. Commit `demoMode=true` first (creation guards and a link-time predicate, item 5, start failing).
2. Then retrieve/expire known open sessions.
3. Accept that a buyer already on Stripe Checkout can still pay during (2); that completion is handled by retrieve+refund on the toggle **and** the webhook refund backstop, not by a DB transaction.

---

## 2. Treating a completed session as a no-op keeps the money

**Spec text:**

> Idempotent: a session already expired/completed is a no-op, not an error.

Stripe will not expire a session that is already `complete`. “No-op” on `complete`+`paid` is charge-without-fulfillment — the exact #1574 refute.

Expire also does not prevent a pay that is in flight. The buyer’s open Checkout tab can succeed while `expire()` is in flight; Stripe then returns “A Checkout Session can only be expired if it is in an open state.”

Today’s sweep does `.catch(() => null)` on every expire error. An implementer following “completed is a no-op” will keep that swallow, and a completed session will not be refunded on the toggle.

**Change the spec now.** On toggle, for each known `stripeCheckoutSessionId`:

- `retrieve` the session.
- `open` → `expire`.
- `complete` and `payment_status === 'paid'` → **refund that PaymentIntent now** (idempotency key on the PI). Do not wait for the webhook.
- `expired` / already-expired error → local cancel only.
- Network / 5xx / unknown → **do not treat as success**; retry or fail the action so the admin retries. Demo mode stays true so new creates stay blocked.

---

## 3. The refund backstop is specified on a branch the webhook will not take

**Spec text:**

> Keep a demoMode check in `confirmPaidRegistration` / `confirmPaidGroupOrder` that, if a captured payment for a now-demo event somehow arrives, **issues a Stripe refund**
>
> With #1 in place this should be unreachable

“Keep” is the wrong verb. The single-ticket path already has that check and **does not refund**. `confirmPaidRegistration` cancels a PENDING+demo row, records the PI, logs `ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED`, returns 200. Tests in `tests/unit/stripe-webhook.test.ts` pin exactly that. Codex refuted this as #1574.

Worse: fix #1 marks local rows `CANCELLED`/`EXPIRED` *before* the webhook. Existing order in `confirmPaidRegistration` is:

1. `status === 'CANCELLED'` → `already_cancelled`, record PI, **no refund**, 200. This branch is **not** gated on `demoMode` (intentional, #1571 round-2).
2. Only then: PENDING + `demoMode` → `demo_mode` reject, also **no refund**.

After the toggle sweep, a `checkout.session.completed` for that session **always hits (1)**. Adding a refund only to (2) leaves the money in place. A reviewer who reads the current function will block on that in one pass.

Group is worse. `confirmPaidGroupOrder` does not read `demoMode` at all (`event: { select: { totalCapacity: true } }`). If the toggle marks the order `EXPIRED`/`CANCELLED`, the next line is:

```text
if (order.status !== 'PENDING' || ...) throw new Error('Group order cannot be confirmed')
```

That is a 500. Stripe retries forever. No refund. Charge kept. That is the group form of the #1574 finding.

**Change the spec now:**

- Any path that **does not fulfill** a captured Checkout payment must refund the PaymentIntent, then return 200. That includes `already_cancelled`, PENDING+demo, and group orders whose status is no longer `PENDING`.
- Refund **outside** `runInventoryTransaction`. Do not hold SERIALIZABLE inventory locks across Stripe.
- If `refunds.create` fails, return 5xx so Stripe retries. A 200 after a failed refund is keeping the money. Idempotency key: `conference-os-demo-reject-<paymentIntentId>` (one PI per group order — refund once, not per seat). Follow the existing bulk-refund pattern in `tickets/actions.ts` (Stripe is the money fact; DB is second).
- Do **not** fulfill then refund. Do **not** demote `CONFIRMED` / `GROUP_RESERVED` / `PAID` tickets when demo is toggled on later. Existing test: “does not demote a CONFIRMED registration when the event is in demoMode.”
- `charge.refunded` / `refund.created` will then hit `#1293` `handlePaymentLifecycleEvent`. Those handlers no-op when no row is in `LIVE_PAID`. Pin that so the implementer does not invent a second cancel/restore.

---

## 4. Gating the refund on “now-demo” reopens #1571 round-2

**Spec text:**

> if a captured payment for a now-demo event somehow arrives

Sequence already on the books:

1. Session created (`demoMode=false`).
2. Toggle on → local cancel + expire (expire may lose the race; payment captured).
3. Admin toggles demo **off**.
4. Delayed `checkout.session.completed` arrives.

Current `demoMode` is false, status is `CANCELLED` → `already_cancelled`, no refund. The spec’s “now-demo” predicate misses this. The webhook test named “even after demoMode has been toggled back OFF” exists specifically so nobody gates this branch on current `demoMode`.

**Change the spec now:** refund is required when we refuse to confirm a captured payment that belongs to a session this sweep/backstop is responsible for — not when `event.demoMode` happens to be true at webhook time. Practical pin without schema: **every captured-payment reject path in `confirmPaidRegistration` / `confirmPaidGroupOrder` refunds** (demo and non-demo `already_cancelled`). Charge-without-a-ticket is never a 200 with the money kept. If that is too wide vs ordinary hold-expiry (today PENDING+expired-hold can still confirm if capacity remains; CANCELLED never confirms), then store a sweep marker when demo cancel happens and refund on that marker **or** current demoMode **or** matching `stripeCheckoutSessionId` after a demo expire. “Now-demo” alone is not enough.

---

## 5. The create-then-link race is unmentioned — sweep cannot see the session

**Spec text:**

> no create-then-pay window across the toggle

Neither checkout route re-checks `demoMode` at **link** time. Group link is:

```ts
where: { id: order.id, status: 'PENDING', stripeCheckoutSessionId: null }
```

Single is the same idea without a `demoMode` predicate.

Interleaving:

1. Buyer passes the creation-time `demoMode=false` guard.
2. Toggle commits `demoMode=true` and `findMany`s sessions. This registration has `stripeCheckoutSessionId: null`. Sweep expires nothing.
3. `stripe.checkout.sessions.create` returns. `updateMany` links the session.
4. Payable session now exists on a demo event. Buyer pays. Group confirm records PAID.

The webhook backstop is the only coverage, and items 3–4 show it as specified will not refund.

**Change the spec now.** Both checkout `updateMany` links must include `event: { demoMode: false }` (or equivalent). If `count !== 1`, expire the session just created (the routes already expire on a failed link). That closes create-vs-toggle on the DB row without a distributed transaction. Combined with retrieve+refund on toggle and a refunding webhook, this is the real serialization.

Item 2 of the spec (“ADD `checkDemoEvent` to the single route if missing”) is a miss: the single route already refuses on `registration.event.demoMode` at line 82 (`#1457`). Adding a separate `checkDemoEvent()` round-trip does not close the link race and can make TOCTOU worse.

---

## 6. Creation-guard test `→ 403` is a false gate

**Spec text:**

> Creation blocked on demo (single + group) → 403, no session created.

Both GET checkout paths **redirect** with the Demo Mode message. Tests already pin that:

- `tests/unit/stripe-checkout.test.ts` — location `/events/.../register`, `ERR_REG_002`, never calls Stripe.
- `tests/unit/group-checkout.test.ts` — location group register URL, Demo Mode in the query.

An implementer who “fixes” this to HTTP 403 will fail those tests, break the register error UX, and still not address the toggle race. A reviewer will call it an unrelated behavior change.

**Change the spec now:** creation tests stay “no Stripe session created + existing redirect contract.” Do not require 403. `DemoModeMutationError.status = 403` is for Server Actions, not these GET routes.

---

## 7. Tests as written can go green without proving the money invariant

**Spec text:**

> assert the session is expired and a subsequent `checkout.session.completed` for it does NOT record PAID and does NOT leave a real charge (the refund path fires if a charge exists). Break it (skip the expire) → confirm RED.

Three holes:

1. **Vacuous happy path.** Mock `expire` as success, never retrieve a `complete` session, never assert `stripe.refunds.create`. “Does not record PAID” is already true of today’s cancel-without-refund webhook. That is the #1574 green-but-wrong outcome.
2. **“Skip the expire.”** An implementer will add a test-only flag. Reviewer blocks that. Pin two tests instead: (a) toggle calls `expire` on open sessions including **group** orders (today’s `#1464` test explicitly excludes `groupSeat`); (b) webhook on a captured PI for a cancelled/demo row **asserts `refunds.create`** with the PI id. The RED case is (b) with refund omitted, not a hook that skips expire.
3. **Existing `#1464` names.** Extending `turning demoMode on expires open single-ticket sessions and cancels PENDING rows` by renaming/removing it trips the test-integrity sensor. Extend; don’t rename. Add group coverage. Update the webhook tests that currently assert cancel-without-refund.

**Change the spec now.** Name the mock (`stripe.refunds.create`), the PI id, the audit `reason`, HTTP 200 on success / 5xx on refund failure, and that re-delivery does not create a second refund.

---

## 8. Local status enums and “partially-cancelled” are underspecified (will 500)

**Spec text:**

> mark the local rows (registration / groupOrder + its seats) EXPIRED/CANCELLED
>
> never leave paid/reserved or partially-cancelled state

`GroupOrderStatus` is `PENDING | ACTIVE | CANCELLED | EXPIRED`. `TicketPaymentStatus` is `PENDING | PAID | CANCELLED | EXPIRED`. Seat rows are `Registration` (`PENDING` → `GROUP_RESERVED` on pay). The slash lets the implementer pick a combo `confirmPaidGroupOrder` does not handle, which throws (item 3).

You also cannot make 50 Stripe expires one committed unit. Pin **per order/registration**: local cancel of group order + all its PENDING seats in **one DB transaction**; Stripe expire/refund **outside**. Already-`PAID` / `ACTIVE` / `CONFIRMED` / `GROUP_RESERVED` rows are **out of scope** — do not refund live tickets because demo was toggled later.

Keep the `#1464` toggle-OFF guard: do not expire a session if a concurrent toggle-OFF made `event.demoMode` false before the cancel landed. That is not a money hole; reversing it reopens a reviewed session-kill bug.

---

## 9. Process traps that will fail CI, not money (still change if you want a clean implementer pass)

- `npx prisma generate if needed` invites a schema PR. **No schema.** Additive-schema serialization is a hard rule; this lane does not need a column if the refund rule is “every unfulfilled captured PI.”
- Current sweep lives in `settings/actions.ts` but is invoked from `/organizer/admin/demo-mode`. File path is fine; don’t invent a second toggle.
- Owner list: live-card / live-mode Stripe config is owner-gated. This is test-mode billing code → delegated Tier-C. Do not touch live keys.

---

## MUST CHANGE BEFORE IMPLEMENTATION

1. **Replace “same transaction / no window / one committed unit with Stripe.”** Flip `demoMode=true` first; then retrieve/expire; refund immediately if the session is already paid. Stripe stays outside the DB transaction.
2. **Completed session is not a no-op.** Retrieve; if `complete`+`paid`, refund on the toggle with a PI-scoped idempotency key. Distinguish Stripe “not open” from network failure. Do not `.catch(() => null)` every expire error.
3. **Refund on the webhook path the code actually takes after #1:** `already_cancelled`, PENDING+demo, and group orders that are no longer `PENDING`. Never throw (500-loop). Refund outside the inventory transaction. Refund failure → 5xx. Do not fulfill. Do not refund already-fulfilled tickets.
4. **Do not gate that refund on current `event.demoMode` alone** (toggle-off + delayed `completed` webhook).
5. **Close create-vs-toggle at link time:** both checkout `updateMany` links require `event.demoMode === false`; failed link expires the just-created session. Do not “add `checkDemoEvent`” to the single route; it is already guarded.
6. **Creation tests: keep redirect + no session, not 403.**
7. **Tests must assert `refunds.create` (and group expire).** Update the existing cancel-without-refund webhook tests. No test-only skip-expire hook. Don’t rename the `#1464` cases.

If those seven land in the spec, the remaining work is implementation. If they don’t, the first review round will be #1574 again: fulfillment cancelled, card still charged, tests green.

</details>

