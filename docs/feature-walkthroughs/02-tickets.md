# FW-02 — Configure ticket types

## Meta

| Field | Value |
|---|---|
| **id** | `FW-02` |
| **audience** | Organizer |
| **start route** | `/organizer/events/<slug>/tickets` |
| **auth** | Clerk admin |
| **seed** | Existing demo event |
| **target length** | 60–75 seconds |

## Success proof

At least one ticket type is visible in the manager with name, price or free badge, and capacity or availability context.

## Storyboard

| # | On screen | Narration | ~sec |
|---|---|---|---|
| 1 | Tickets page in the event workspace. | Tickets define what people can buy or claim for this event. | 5 |
| 2 | Show existing ticket types list (or empty state, then open create). | Each type has a name, price, and capacity rules. | 6 |
| 3 | Open create or edit for one type. Fill name (e.g. General Admission), price, capacity. | Set capacity before you open registration so you do not oversell. | 12 |
| 4 | Point out optional sale window fields if present. | Sale windows are optional. A missing start means available when event sales are open; a missing end means open until another rule closes it. | 12 |
| 5 | Save; list refreshes with the type. | Save the type, then open the public register page in a private window to confirm what attendees see. | 10 |
| 6 | Hold on list. | Stripe checkout only works when your install has valid Stripe configuration. Do not advertise live payments on test keys. | 10 |

## Notes for capture

- Use free tickets for demos when Stripe is placeholder.
- Never show live secret keys or webhook secrets.
- Vendor / volunteer role kinds may appear depending on branch maturity — only narrate labels that are on screen.
