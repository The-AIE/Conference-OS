# FW-01 — Create an event and open settings

## Meta

| Field | Value |
|---|---|
| **id** | `FW-01` |
| **audience** | Organizer (admin role) |
| **start route** | `/organizer/events` |
| **auth** | Clerk signed-in admin |
| **seed** | Demo org with no conflicting slug; or use **New event** on seeded install |
| **target length** | 60–90 seconds |

## Success proof

Event workspace Overview is visible for the new slug; Settings shows event name, dates, and timezone populated.

## Storyboard

| # | On screen | Narration | ~sec |
|---|---|---|---|
| 1 | Organizer events list (`/organizer/events`). Cursor rests, no click yet. | ConferenceOS gives your team one workspace per event. Start from the organizer events list. | 6 |
| 2 | Click **New event**. Form appears. | Create a new event with a clear name and a stable URL slug. | 5 |
| 3 | Fill name, slug, dates, timezone, format. Pause so fields are readable. | Set the dates and timezone carefully. Public pages and the schedule will use this timezone. | 12 |
| 4 | Submit / save. Land on event workspace Overview. | After save, you land in the event workspace — your home base for tickets, program, and operations. | 8 |
| 5 | Open **Settings** from the event nav. Scroll slowly past Event details and Branding. | Complete Settings before you share public links: details, branding, venue, and policies. | 12 |
| 6 | Highlight the public URL pattern on screen or open the event landing in a new tab if easy: `/events/<slug>`. | Public routes live under slash events slash your slug. Always test that URL signed out before you announce it. | 10 |
| 7 | Return to Overview; hold. | Once settings look right, move on to tickets and the program. | 5 |

## Notes for capture

- Mask any real email in the admin chrome.
- Prefer a throwaway slug like `demo-walkthrough` that seed can recreate.
- Do not open Danger Zone or destructive actions.
- If the form validation blocks save, fix seed data rather than inventing UI narration for errors.
