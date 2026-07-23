# FW-07 — Messaging and broadcasts

## Meta

| Field | Value |
|---|---|
| **id** | `FW-07` |
| **audience** | Organizer |
| **start route** | `/organizer/events/<slug>/messaging` |
| **auth** | Clerk admin |
| **seed** | Demo event with registrations; Resend/Twilio may be unset |
| **target length** | 60–75 seconds |

## Success proof

Composer shows audience selection and message body; prefer stopping at **preview / draft** rather than a live send to real addresses. If a test send is required, target a single demo inbox only.

## Storyboard

| # | On screen | Narration | ~sec |
|---|---|---|---|
| 1 | Messaging page. | Messaging lets you reach attendees by email or SMS from the event workspace. | 6 |
| 2 | Open new broadcast / composer. | Start a broadcast and pick the audience carefully. | 5 |
| 3 | Show audience controls (ticket class, status, checked-in, sponsors if present). | Audience filters combine with channel and category preferences so you only contact people who opted in. | 12 |
| 4 | Type a short subject and body (demo copy). | Write clear logistics copy. Required event notices and marketing promotions are different categories. | 10 |
| 5 | Point at channel toggles if present; do not send SMS if Twilio unset. | Email and SMS integrations are optional. Unset providers must degrade safely — do not present them as active. | 10 |
| 6 | Hold on review step or cancel without mass send. | Review recipients before send. For walkthroughs, stop at draft or a single test address. | 8 |

## Notes for capture

- **Never** send a real broadcast to a production list in a recording session.
- If the UI blocks send when Resend is missing, narrate that as correct degradation.
