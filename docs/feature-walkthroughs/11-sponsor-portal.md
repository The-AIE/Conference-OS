# FW-11 — Sponsor portal

## Meta

| Field | Value |
|---|---|
| **id** | `FW-11` |
| **audience** | Sponsor contact |
| **start route** | `/sponsor/<eventSponsorId>` (or organizer-provided claim link) |
| **auth** | Clerk user associated to demo sponsor |
| **seed** | EventSponsor with portal fields and non-secret assets |
| **target length** | 45–60 seconds |

## Success proof

Sponsor dashboard shows event association, public profile fields, and tier/benefits context without attendee PII dumps.

## Storyboard

| # | On screen | Narration | ~sec |
|---|---|---|---|
| 1 | Sponsor dashboard. | Sponsors work in an event-scoped portal provisioned by the organizer. | 6 |
| 2 | Show company profile / logo fields. | Keep logos, links, and booth details current before the public pages go live. | 10 |
| 3 | Benefits or passes panel if present. | Benefits and comp tickets follow the tier the organizer assigned. | 8 |
| 4 | Emphasize absence of full attendee directory if UI is asset-focused. | Portal access does not mean unrestricted attendee data. Lead capture follows consent and event policy. | 10 |
| 5 | Hold on dashboard. | Use the organizer’s deadlines for assets, booth logistics, and fulfillment. | 6 |

## Notes for capture

- Never show another event’s sponsor data.
- Mask private contract and billing fields.
