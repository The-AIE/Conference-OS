# Community partners, managed like sponsors (#27)

Status: in build, slice 1 of 2. Owner: Mark. Tier C (money: changes what checkout charges).

## Problem

Community partners are free-tier `EventSponsor` rows paired with an
`AffiliateOrganization` (#320). Organizers can create them and give them a
scholarship quota, but the Community Partners screen is missing three things
the 2027 partner package promises:

1. **A discount for each partner's community.** Each partner gets its own
   25% code named for the group (`CED25`, `RIOT25`). Today an organizer makes
   codes one at a time in Discount Codes, and nothing ties a code to a partner.
2. **A partner page that applies the discount automatically.** `/partners` is
   one logo grid, and `/register` only applies a code someone types in.
3. **Sponsor-style management.** Passes, the portal invite, and the benefit
   checklist live only in Sponsorship → Sponsors. Community Partners has none of
   them.

## Design

No schema change. A partner's code is linked the same way a sponsor's comp-pass
override already is: as a key inside `EventSponsor.customBenefits`.

| Piece | Where | Behavior |
|---|---|---|
| Code link | `customBenefits.partnerDiscountCodeId` | Points at a `DiscountCode` on the same event. Read and merged by pure helpers in `src/lib/partner-discount-code.ts`. |
| Code name | `suggestPartnerDiscountCode(name, percent)` | Uppercase letters and digits from the partner name, a leading "The" dropped, capped at 40 characters, then the percent: "The Loading Dock" → `LOADINGDOCK25`. |
| Create one | Community Partners → partner row → **Create code** | Creates the `DiscountCode` (percent off, no use limit, no expiry), audit-logs it like Discount Codes does, and links it. If a code with that name already exists anywhere, it refuses and names the clash. It never links a code the partner didn't get from this button. |
| Create all | Community Partners → **Create codes for all partners** | The same thing for every partner without a code. Reports one line per partner: created, already had one, or why it failed. |
| Auto-apply | `/events/[slug]/register?code=CED25` | Prefills the code field and validates it once on load, through the existing `validateDiscountCode` action. A bad code shows the existing error, and the person can still register at full price. |
| Partner page | `/events/[slug]/partners/[partner]` (name slug when unique in the event, else the EventSponsor id) | The same public booth page sponsors get (logo, description, virtual booth content the partner edits in their portal), labeled Community Partner. Adds **Register with 25% off** linking to `/register?code=…` when the linked code is live, or a plain **Register** button when it isn't. The `/partners` grid links each card here. |
| Portal | `/sponsor/[eventSponsorId]` | Shows "Your community code", the percent, the partner page link, and copy buttons. |
| Organizer view | Community Partners row | Shows the code, the percent, and the number of registrations that used it. |
| Sponsor parity | Community Partners row | Staff passes (allotment, override, and claimed count) and **Invite to portal**, using the same server actions as Sponsorship → Sponsors. Links to the event's Sponsorship page, where the partner's card has the benefit checklist and booth. |

## Rules

- Codes are matched case-insensitively, as everywhere else (`toUpperCase()`).
- The query param is trimmed and uppercased, and only `[A-Z0-9_-]` up to 64
  characters is used. Anything else is ignored, not echoed back.
- The public page shows only public data: the code and its percent. It never
  shows usage counts, contacts, or passes.
- A partner page renders only when `isPublicEventSponsor` is true and the tier
  is a partner tier.
- The registration price still comes from `applyDiscountCents`. The page never
  computes its own discount.

## Acceptance criteria

1. Opening `/register?code=CED25` prefills and applies the code. The shown
   price is 25% off, and checkout charges that same amount.
2. A bad code in the link shows the existing error, and registration works at
   full price.
3. Create code and Create codes for all partners each make an `ORGNAME25` code
   linked to the partner. A second run doesn't create duplicates.
4. A partner page shows Register with 25% off and links to the register page
   with the code.
5. The portal shows the partner's code and partner page link.
6. Community Partners shows passes, the portal invite, and code usage for each
   partner.
7. Unit tests cover code naming, the `customBenefits` merge and read,
   query-param parsing, and bulk-create idempotency.

## Slice 2 (follow-up)

- The full benefit checklist and add-ons inline on Community Partners, instead
  of a link to the sponsor card.
- MCP tools `create_discount_code` and `set_partner_discount_code`, so agents
  can do this without the organizer UI.
- Per-ticket-type limits on a code.
