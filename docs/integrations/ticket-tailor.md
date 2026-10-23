# Ticket Tailor integration — ConferenceOS

**Status:** spec, not built. Target milestone **1.1 — Ticketing (Oct 2026)**.
**Decided 2026-07-27 (Mark)** after evaluating Luma, RunSignup, Ti.to, pretix, RegFox,
TicketSpice, Ticketbud, Eventzilla, TicketSource, and Checkout Page.

## Why Ticket Tailor

At conference ticket prices, **percentage fees are the disqualifier**. A 2–3% cut of a $400
ticket is $8–12; a flat fee is $0.30–0.75. At ~800 paid tickets that is the difference between
$7,000–9,600 and roughly $500.

Ticket Tailor is the only platform evaluated that combines all four requirements:

| Requirement | Ticket Tailor |
|---|---|
| Per-attendee data, not purchaser-only | `/v1/issued_tickets`, distinct from `/v1/orders` |
| Custom questions per attendee | Attendee questions asked per ticket issued, assignable per ticket type |
| API not behind a premium tier | Included for all customers |
| Cheap comps for media/staff/volunteers | 2,000 free tickets/year at no cost |

Bonus: a **native per-attendee waiver** feature, which serves the attendee half of #795 and the
release half of #785 without ConferenceOS building either.

Rejected and why: **Luma** (API behind $59/mo Plus), **RegFox** (API behind Premium tier;
~$4,800/yr), **RunSignup** (purchaser-level API only — a company buying 5 seats yields one name),
**Ti.to / Ticketbud / pretix hosted** (percentage pricing, $7,200–9,600), **Checkout Page**
(payment-page builder, not conference ticketing).

---

## 1. Division of responsibility

| Concern | Owner |
|---|---|
| Paid ticket sales, checkout, payment | **Ticket Tailor** |
| Attendee questions at purchase (dietary, accessibility, waiver, SMS) | **Ticket Tailor** |
| Discount / scholarship codes | **Ticket Tailor** (created there, recorded in COS) |
| Comped registrations — media, staff, volunteers, comped speakers | **ConferenceOS** (native, no money involved) |
| Attendee record of truth for the app | **ConferenceOS** `Registration`, imported |
| Badges / QR | **ConferenceOS** |
| Check-in at the door | **Decide before building — see §7** |
| Activity log | **ConferenceOS** |

`Registration` stays the spine — 15 models key off `registrationId`, so rows must exist for
badges, check-in, broadcasts, session sign-ups, and the activity feed.

---

## 2. API surface (verified against the published docs, 2026-07-27)

- **Base URL:** `https://api.tickettailor.com`
- **Auth:** HTTP Basic. API key as the username with a trailing colon and empty password
  (Stripe-style), or a Base64-encoded `Authorization` header. Keys are managed in box office
  settings and are **scoped to a single box office**.
- **Pagination:** cursor-based — `starting_after`, `ending_before`, `limit` (max **100**).
- **Rate limit:** 5,000 requests / 30 minutes. Response headers `X-Rate-Limit-Limit`,
  `X-Rate-Limit-Remaining`, `X-Rate-Limit-Reset`, plus `Retry-After` on 429.
- **Format:** JSON. Currency in **cents**, ISO 4217 codes, no decimals.

Resources we care about:

| Resource | Use |
|---|---|
| `/v1/issued_tickets` | **Primary.** Per-attendee records → `Registration` |
| `/v1/orders` | Purchase/payment context, refunds |
| `/v1/events` | Map a COS event to a Ticket Tailor event |
| `/v1/check_ins` | Check-in sync (§7) |
| `/v1/discount_codes` | Scholarship code reconciliation |
| `/v1/checkout_forms` | Read the configured attendee questions to drive field mapping |
| `/v1/waitlist_signups` | Optional; native waitlist if we enable it |
| `/v1/holds` | Optional; blocking inventory for comps/sponsors |

**Webhooks** are available. Payload envelope: `id` (idempotency key), `created_at` (UTC),
`event` (type), `resource_url`, `payload` (the changed resource). Their docs explicitly
recommend deduping on `id`.

### ⚠️ One unverified assumption

**Whether `/v1/issued_tickets` returns attendee custom-question answers in its payload** could
not be confirmed — their docs site blocks automated fetching, and the help centre only documents
the UI. Everything else here is verified.

This is load-bearing. **Verify it in the sandbox before writing the importer** (§12). If answers
are not on the issued ticket, check `/v1/orders` and `/v1/checkout_forms` and adjust the mapping;
if they are nowhere in the API, escalate — that would reopen the platform decision.

---

## 3. Ticket Tailor configuration (Mark, not an agent)

The form is configuration, not code, but it is a dependency of the importer. Build it once and
**write it down in a runbook** so next year is a copy, not an archaeology project.

Attendee questions (asked per ticket issued, not per order):
- Dietary needs / allergies
- Accessibility needs
- **Photo & recording release** — use the native waiver feature
- SMS opt-in — see the TCPA constraint below
- Job title, organization (badge data)

Buyer-only questions: billing contact, PO/invoice reference.

**SMS opt-in is the one with a legal constraint.** TCPA requires express affirmative consent with
clear disclosure. It cannot be pre-checked and it cannot be buried in terms. Capture the exact
disclosure text and store it as evidence — `Registration.smsConsent` / `smsConsentAt` /
`smsConsentSource` already exist, and `AttendeeConsent.consentText` is the versioned-evidence
rail. If Ticket Tailor cannot render compliant language, fall back to a ConferenceOS opt-in
surface. **Do not ship a weaker disclosure to save a step.**

Also configure: ticket types matching COS tiers, sale windows, a media/comp ticket type if any
comps run through Ticket Tailor rather than natively, and branding/CSS so checkout matches the
event's theme.

---

## 4. Import architecture — poll, not webhooks

**Scheduled poll of `/v1/issued_tickets`, upsert by Ticket Tailor issued-ticket ID.**

Idempotent by construction: every run converges, a missed run self-heals on the next, no
signature verification path to get wrong, no replay defense. The poll *is* its own reconciler.
This is why the workstream is not Tier C.

Webhooks stay a documented later upgrade (§11), not 1.1 scope.

```
Inngest scheduled fn (hourly)
  └─ for each Event with ticketTailorEventId configured
       └─ GET /v1/issued_tickets?event_id=…&limit=100  (cursor: starting_after)
            └─ upsert Registration by externalId = issued_ticket.id
                 ├─ map core fields  (§5)
                 ├─ map fieldData → dietary / accessibility / consent  (§5)
                 ├─ write activity row  (§9)
                 └─ accumulate run summary
```

Rules:
- **Upsert keyed on the Ticket Tailor issued-ticket ID.** Never on email — one person can hold
  two tickets, and emails change.
- Voided / refunded tickets **cancel** the COS registration. Never delete — downstream rows
  (`SessionSignup`, `BroadcastRecipient`, activity) reference it.
- COS-owned fields are never overwritten once set (same fill-empty rule as the Beehiiv sync in
  `src/lib/esp/webinar-registrant-sync.ts` — follow that precedent).
- Respect `X-Rate-Limit-Remaining`; back off on 429 using `Retry-After`.
- A page failure aborts that event's run and reports it. Partial progress is fine — the next run
  picks up where it left off.
- Manual "import now" button in the organizer registrations view.

---

## 5. Field mapping

| Ticket Tailor | ConferenceOS |
|---|---|
| `issued_ticket.id` | `Registration.externalId` (unique, the upsert key) |
| holder first / last name | `Registration.firstName` / `lastName` |
| holder email | `Registration.email` |
| ticket type | `Registration.ticketTypeId` (mapped via config) |
| order id | stored for payment context |
| status (valid / void) | `Registration.status` |
| Dietary answer | dietary field, **encrypted at rest per #95** |
| Accessibility answer | accessibility field, **encrypted at rest per #95** |
| Waiver signature + timestamp | `AttendeeConsent` (`consentText`, `consentVersion`) |
| SMS opt-in answer | `smsConsent` / `smsConsentAt` / `smsConsentSource` |
| Job title, organization | badge + directory fields |

Mapping lives in **config, not hardcoded** — question labels will change between years. Read
`/v1/checkout_forms` to enumerate the configured questions and map by question ID where possible,
falling back to label match. Raw unmapped answers are preserved in a payload column for audit.

---

## 6. Comped registrations stay native

Media (#792), staff, volunteers, and comped speakers write `Registration` rows directly in
ConferenceOS. No money, no third party, real QR badges. Nothing in this spec changes that path.

Ticket Tailor's 2,000-free-tickets allowance is available if comps ever need to run through it
for inventory reasons, but the default is native.

---

## 7. Check-in — decide before building

**Open question: does Example Conf check in at the door with ConferenceOS QR, or Ticket Tailor's app?**

- **ConferenceOS owns the door** (recommended if you want printed badges): COS QR scans against
  the imported registration; optionally `POST` to `/v1/check_ins` so Ticket Tailor's dashboard
  agrees. Comped registrants work identically, which is the deciding advantage — they never
  existed in Ticket Tailor.
- **Ticket Tailor owns the door:** import check-in state from `/v1/check_ins` on the poll.
  Simpler, but comped attendees have no Ticket Tailor record to scan.

Given media, staff, and volunteers are all comped and native, **ConferenceOS should own the door.**

Check-in must be idempotent — scanning twice never double-counts.

---

## 8. Scholarships and discount codes

Organizer creates the code in Ticket Tailor. ConferenceOS stores it on the scholarship
application and emails it on approval. `/v1/discount_codes` is read for reconciliation — flag
codes that were issued but never redeemed, or redeemed more than the approved count.

No code *push* from COS. That was #514 and it is cut.

---

## 9. Activity rows

Every import writes through the unified activity path (#789):
- registration imported (new)
- registration updated (changed answers, cancellation)
- check-in
- consent captured

Import failures surface in the feed, not only in logs.

---

## 10. Configuration

Per event: `ticketTailorEventId`, question→field mapping.
Per box office (org-level): API key — **server-only**, never client-exposed. Keys are box-office
scoped, so multi-box-office setups need one key each.

Update `.env.example`, the bootstrap doctor, and the integrations catalog
(`src/lib/integrations/catalog.ts`) with a configured/unconfigured state. Add contextual help for
every field (#723 pattern).

---

## 11. Explicitly out of scope

- Webhook ingest — poll first; webhooks are a later upgrade reusing this importer
- Writing ticket types or discount codes to Ticket Tailor
- Taking payment in ConferenceOS (native Stripe path stays in the codebase, flagged off per #784)
- Waitlist and Holds — available, not 1.1
- Memberships, bundles, vouchers, event series

---

## 12. Verify first — the sandbox hour

Before any code. Free account, no fee until you sell.

1. Create the Example Conf 2027 event with two ticket tiers
2. Add an attendee question (meal choice) and a waiver
3. Buy a test ticket
4. `GET /v1/issued_tickets` — **are the answers in the payload?**
5. `GET /v1/checkout_forms` — can questions be enumerated for mapping?
6. Look at checkout on a phone — good enough for the event's theme?

Steps 4 and 5 settle §2's open assumption and §5's mapping design. Step 6 settles the only axis
where Luma beat Ticket Tailor.

---

## 13. Acceptance criteria

- [ ] Server-only API client: Basic auth, cursor pagination, rate-limit headers honored, 429 backoff
- [ ] Scheduled importer upserts `Registration` by issued-ticket ID; re-running is a no-op
- [ ] Voided/refunded tickets cancel rather than delete
- [ ] Attendee question answers map to dietary / accessibility / consent / SMS fields
- [ ] Dietary and accessibility encrypted at rest (#95); consent stores exact text + version
- [ ] SMS consent is affirmative, evidenced, and STOP-honoring — or falls back to a COS surface
- [ ] Check-in path decided and implemented per §7, idempotent
- [ ] Import run summary (created / updated / cancelled / errored) visible to organizers
- [ ] On-demand "import now"
- [ ] Reconciliation surfaces COS↔Ticket Tailor count mismatches
- [ ] Activity rows for every import outcome
- [ ] Runbook covering form build + field mapping, so next year is a copy
- [ ] Tests: fresh import, re-import no-op, void/refund, changed answers, 429 backoff, partial page failure

---

## 14. Estimate

| Item | Est |
|---|---:|
| API client (auth, pagination, rate limits) | 1d |
| Issued-ticket importer + field mapping | 2d |
| Mapping config + runbook | 0.5d |
| Check-in sync | 0.5d |
| Form configuration + TCPA verification | 0.5d |
| Reconciliation report | 0.5d |
| **Total** | **5d** |

Contingency 6–7d if the custom-answer payload requires a second call to `/v1/orders` or
`/v1/checkout_forms` per ticket.

Owner time (not agent-days): account + form build ~0.5d, branding pass ~0.5d.

All of it sits in **1.1**, so none of it touches the near-term 1.0 week.
