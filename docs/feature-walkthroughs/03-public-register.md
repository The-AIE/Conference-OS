# FW-03 — Public registration (pilot candidate)

## Meta

| Field | Value |
|---|---|
| **id** | `FW-03` |
| **audience** | Attendee (public) |
| **start route** | `/events/<slug>` then `/events/<slug>/register` |
| **auth** | None (signed-out browser) |
| **seed** | Demo event with at least one free, available ticket |
| **target length** | 45–60 seconds |
| **pilot** | Preferred first capture POC |

## Success proof

Confirmation or post-register success UI for the demo attendee (ticket name visible). Prefer free path so checkout does not block the pilot.

## Storyboard

| # | On screen | Narration | ~sec |
|---|---|---|---|
| 1 | Public event landing. Hero and primary CTA visible. | Every event has a public home under slash events slash its slug. | 6 |
| 2 | Click Register (header or CTA). Land on register page. | Registration is a dedicated public flow — no organizer login required. | 6 |
| 3 | Ticket type list; select free General Admission (or demo free tier). | Choose an available ticket type. Capacity and sale windows control what appears here. | 8 |
| 4 | Fill name and email (use obvious demo values like `Demo Attendee` / `demo@example.com`). | Enter the attendee details the event requires. Keep confirmation email accurate. | 10 |
| 5 | Submit. If free path, skip payment; if paid, stop before live card entry and cut to confirmation fixture — or use Stripe test mode only. | Free tickets confirm immediately. Paid tickets use hosted checkout when Stripe is configured. | 10 |
| 6 | Confirmation screen. Hold. | Keep the confirmation details. That registration is what staff will check in on event day. | 8 |

## Notes for capture

- **Best pilot:** free ticket, signed-out Chrome, no Clerk.
- Mask email field if recording will be public.
- Do not complete a live payment against production Stripe.
- If inventory is sold out, reseed — do not narrate an error state as the happy path.
