---
status: superseded
superseded_by: Ticket Tailor
superseded_on: 2026-07-27
issue: "#1063"
---

**Superseded by Ticket Tailor (2026-07-27).** See `docs/integrations/ticket-tailor.md` and `docs/MILESTONES.md`. Kept for historical design context only.

# Luma Checkout Integration — Design Doc

**Status:** Proposed
**Owner lane:** `agent:codex` (money / registration / **Tier C** — never delegate to a cheap model)
**Epic:** #512
**Decision date:** 2026-07-23
**Last updated:** 2026-07-23

---

## 1. Summary

ConferenceOS adopts **Luma as the checkout / payment path** for ticket sales, while
keeping ConferenceOS as the **source of truth** for the ticket catalog, pricing rules,
discount logic, and the buyer-facing experience.

The buyer browses tickets and sees discounts **natively on our site**. At the moment of
purchase we hand off to Luma's checkout (embed or direct link) with the correct ticket
type and coupon pre-selected. Luma charges the card into **our own connected Stripe
account** — Luma never holds funds — and then fires **webhooks** back to ConferenceOS so
orders, attendees, and check-in state stay in sync.

This is a **deterministic data integration**: an API push out, a webhook stream back, a
mapping table in the middle, and a reconciliation job on top. **No LLM sits in the money
path.** AI is used only to build the integration and to *report* drift, never to *perform*
the sync.

## 2. Why Luma (recap of the decision)

- Runs on our **own connected Stripe account** → funds land in Stripe instantly, no Luma
  custody, no payout holds beyond our own Stripe schedule.
- Luma owns **fraud, PCI scope, and QR check-in** — the risky, undifferentiated parts.
- **Luma Plus = 0% platform fee** (only Stripe 2.9% + $0.30). Plus is also the tier that
  unlocks the **API and webhooks** we depend on.
- **NC admission tax does not apply** to our conference (educational-seminar exclusion,
  NCDOR SD-13-4), so Luma's tax-collection feature is not required.
- Routes around the native path's launch blockers (#92 live Stripe key/webhook, #20
  checkout compliance) without throwing away our ticket taxonomy.

## 3. Core principle: who owns what

| Concern | Source of truth | Notes |
|---|---|---|
| Ticket catalog, tiers, naming | **ConferenceOS** | Pushed into Luma as ticket types |
| Pricing rules / discount **engine** | **ConferenceOS** | Resolves to a concrete Luma ticket type + coupon before handoff |
| Price charged **at point of sale** | **Luma** | Whatever we pushed; Luma enforces it on the card |
| Coupon / promo definitions | **ConferenceOS**, mirrored to Luma | Buyer is charged Luma's coupon, so it must exist in Luma |
| Inventory / capacity at sale | **Luma** (authoritative), mirrored in ConferenceOS | Luma is where the sale happens; we mirror via webhooks |
| Order / payment record | **Luma + Stripe** | Ingested into ConferenceOS via webhook |
| Attendee record, check-in | **ConferenceOS** (mirror), Luma (live) | `Guest Updated` webhook keeps check-in in sync |

**The one rule that makes or breaks it:** whatever price or discount we display on our site
must already exist in Luma as the ticket type / coupon we pass across. Our pricing engine
can be arbitrarily clever, but it must **resolve to a concrete Luma object** before
handoff. If our display drifts from what Luma will charge, the buyer sees $299 and gets
charged $349. Reconciliation (§9) exists to catch exactly this.

## 4. Architecture

```
  ConferenceOS ──push (API: ticket types, coupons)──▶ Luma (Plus API)
  • Ticket catalog (SoT)                              • Checkout
  • Pricing / discount engine                         • Stripe (our acct)
  • Native buyer UI                                    • QR / check-in
  • Mapping table
  • Webhook ingest      ◀──webhooks (Ticket/Guest Registered,──┐
  • Reconciliation job     Guest Updated, Event Canceled)       │
        │                                                       │
        └─ handoff: embed / direct link (ticket type + coupon preselected) ─▶ Buyer ─▶ Luma
```

Three workstreams:

1. **Native presentation layer** — render the ConferenceOS catalog, tiers, and resolved
   discounts on our domain; wire the handoff to Luma's embed/direct link. (Not Tier C on
   its own, but must pass the *resolved* ticket type + coupon.)
2. **Catalog / coupon push** *(Tier C — #514)* — upsert ticket types and coupons into
   Luma via the API whenever the catalog publishes; persist the Luma IDs in a mapping table.
3. **Webhook ingest + reconciliation** *(Tier C — #513)* — receive Luma webhooks,
   idempotently record orders / attendees / check-in, and run a scheduled reconciliation
   that flags any drift between ConferenceOS, Luma, and Stripe.

## 5. Luma API surface we rely on

Luma API and webhooks require a **Luma Plus** subscription on the calendar. Full spec:
`https://public-api.luma.com/openapi.json`.

**Write operations used**

- **Ticket types** — create, update, retrieve, list, delete.
- **Coupons** — create / update at both event level and calendar level.
- **Guests** — add, update status, manage tickets, invitations (for comps / claim links).
- **Events** — create / update / cancel (if we ever provision events from ConferenceOS).
- **Webhooks** — full CRUD to register our endpoint.

**Read operations used**

- Fetch events, ticket types, coupons, guests for reconciliation and back-fill.

**Rate limits**

- Calendar API key: **200 requests / minute** per calendar.
- Organization API key: **500 requests / minute** per organization.
- `429 Too Many Requests` on overflow → back off and retry with jitter.

## 6. Webhook events

Registered via the API; delivered to a signed ConferenceOS endpoint. Payload carries a
`type` field and a `data` object.

| Event | Fires when | ConferenceOS action |
|---|---|---|
| `Guest Registered` | A person registers (or a host adds them) | Upsert attendee; trigger once-per-person side effects |
| `Ticket Registered` | Each individual ticket is sold | Record the order line / ticket; generate/mirror QR |
| `Guest Updated` | Guest info changes, **including check-in status** | Sync check-in and attendee fields |
| `Event Canceled` | An event is canceled | Flag / void local mirror; alert ops |
| Calendar / event create / update | Structural changes | Optional: keep local mirror fresh |

**Design rules for the handler**

- **Verify the signature** on every request; reject unsigned/invalid.
- **Idempotent by Luma event/ticket ID** — webhooks can be redelivered; a repeat must be a
  no-op, never a double order or double decrement.
- Use `Guest Registered` for **once-per-person** effects (welcome email); use `Ticket
  Registered` for **per-ticket** effects (QR, seat count).
- Persist the raw payload for audit before acting on it.

## 7. Data model — mapping table

A dedicated mapping/link table is the spine of the integration. Illustrative:

```
LumaTicketTypeMap
  id
  conferenceTicketTypeId   → FK to our ticket model
  eventId                  → our event
  lumaEventApiId
  lumaTicketTypeApiId
  lastPushedAt
  lastPushHash             → detect drift / avoid no-op writes

LumaCouponMap
  id
  conferenceCouponId
  lumaCouponApiId
  scope                    → event | calendar
  code
  lastPushedAt

LumaOrderMirror
  id
  lumaGuestApiId
  lumaTicketApiId
  conferenceRegistrationId
  stripePaymentRef
  amount, currency, couponCode
  status                   → registered | checked_in | canceled | refunded
  webhookReceivedAt
  raw                      → last raw payload (audit)
```

Existing native models (`TicketOrder`, `GroupOrder`, `Registration.inventoryExpiresAt`)
are **reconciled against Luma as order-of-record** for paid tickets, or retired. The
transition must be documented so #92 / #20 are not mistakenly treated as launch blockers.

## 8. Ticket-model mapping (the "multiple models" requirement)

The checkout **provider** changes; the ticket **taxonomy** does not.

| ConferenceOS model | Luma expression | Notes |
|---|---|---|
| General Admission | Luma ticket type | Direct 1:1 |
| Tiered / sequential ladders (#198) | Multiple Luma ticket types, opened in sequence | Atomicity enforced by Luma's inventory |
| VIP / add-ons | Additional Luma ticket types | |
| Comp / scholarship (#495) | Luma **coupon / unlock code** (100% off) | Reconcile oversell semantics vs Luma as SoT |
| Group / corporate — buy N, assign later (F-31 / #134) | Luma multi-quantity + guest invitations / claim links | **Open question** — confirm Luma covers claim-link assignment or keep native |
| Pay-by-invoice (#134) | **Likely native exception** | Luma is card-first; invoice flow may stay in ConferenceOS |

The two open questions (group claim-links and pay-by-invoice) must be **decided and
documented**, not silently dropped.

## 9. Reconciliation

A scheduled job (nightly + on-demand) that diffs three views and flags disagreement:

1. **ConferenceOS** — what we think was sold, at what price, with what coupon.
2. **Luma** — ticket types, coupons, guests, orders (API read).
3. **Stripe** — what was actually charged (our connected account).

Flags, in plain language, when:

- A coupon is live on our site but expired / missing / different in Luma.
- A displayed price ≠ the Luma ticket-type price.
- An order exists in Stripe/Luma but not mirrored locally (missed webhook).
- Local inventory ≠ Luma registration count.

This reporter is a good place for **AI to summarize the diff** ("`EARLYBIRD` is active on
our site but expired in Luma on 2026-07-01") — but the diff itself is computed by
deterministic code, and remediation is a human/coded action, never an autonomous LLM write.

## 10. Handoff mechanics

- **Embed button** (overlay) or **event-page iframe** on our registration flow.
- Pre-select via data attributes / query params: `data-luma-ticket-type=ttyp-…`,
  `data-luma-coupon=CODE`, plus UTM passthrough for attribution.
- **Apple Pay caveat:** Apple Pay does **not** render inside Luma embeds — provide a
  **direct-link fallback** for buyers who want it.

## 11. Non-goals / out of scope

- **Stripe Connect / multi-organizer marketplace** — single-organizer for now; funds go to
  our own connected Stripe. Revisit only if ConferenceOS sells ticketing to other orgs.
- **Migrating historical native orders** — none in production (#92: live key not yet
  configured).
- **An LLM performing the sync** — explicitly rejected (see §1, §9).

## 12. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Display price drifts from Luma charge | Resolve to concrete Luma object before handoff; reconciliation §9 |
| Webhook redelivery → double orders | Idempotency keyed on Luma IDs; §6 |
| Missed webhook → silent gap | Nightly reconciliation back-fills from API read |
| Rate-limit (429) during bulk publish | Batch + backoff with jitter; prefer org key (500/min) |
| Two order-of-record systems | Pick Luma as paid order-of-record; retire/gate native checkout |
| Comp/scholarship oversell (#495) | Reconcile inventory semantics against Luma before go-live |

## 13. Rollout

1. Stand up Luma Plus + API/webhook keys; register signed webhook endpoint.
2. Build mapping table + catalog/coupon push (#514).
3. Build webhook ingest + reconciliation (#513).
4. Wire native presentation + handoff; Apple Pay fallback.
5. Decide group claim-link + pay-by-invoice handling; document.
6. Retire / gate native Stripe Checkout as the money path; update `docs/BACKLOG.md`
   decisions log (supersedes the 2026-07-17 "native Stripe Checkout payment leg" decision).
7. Reconciliation green for a full test cycle before real sales.

## 14. Related issues

Epic **#512**; sub-issues **#514** (catalog/coupon push), **#513** (webhook ingest +
reconciliation). Relates to #22 (Luma publish/RSVP integration — extend, don't fork), #20,
#92, #198, #134, #296, #495, #271. Supersedes the 2026-07-17 native-Stripe decision in
`docs/BACKLOG.md`.

## References

- Luma API — https://help.luma.com/p/luma-api
- Luma API reference — https://docs.luma.com/reference/getting-started-with-your-api
- Luma webhooks — https://help.luma.com/p/webhooks
- Luma coupons — https://help.luma.com/p/create-coupons-for-paid-events
- Luma embed — https://help.luma.com/p/embed-our-checkout-registration-button-on-your-website
- Payouts / proceeds — https://help.luma.com/p/understanding-payouts-and-event-proceeds
- NCDOR admission-charge directive SD-13-4 — https://www.ncdor.gov/documents/directives/sales-use-tax-directive-13-4/open
