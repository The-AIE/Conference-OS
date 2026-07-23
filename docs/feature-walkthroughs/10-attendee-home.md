# FW-10 — Attendee home and onboarding

## Meta

| Field | Value |
|---|---|
| **id** | `FW-10` |
| **audience** | Attendee |
| **start route** | `/events/<slug>/me` (after registration) |
| **auth** | Attendee session or token path as implemented for demo |
| **seed** | Confirmed demo registration with partial onboarding incomplete |
| **target length** | 45–60 seconds |

## Success proof

Onboarding checklist or attendee home shows registration pass/ticket context and next steps (profile, schedule, preferences).

## Storyboard

| # | On screen | Narration | ~sec |
|---|---|---|---|
| 1 | Attendee home / me page. | After registration, attendees land on an event-scoped home with their status and next steps. | 6 |
| 2 | Show pass or ticket summary. | Your ticket and confirmation details live here — not buried in an email alone. | 8 |
| 3 | Onboarding checklist items (profile, schedule, preferences) as present. | The checklist reflects real state: complete what is still open before event day. | 12 |
| 4 | Click through to public schedule if published. | Browse the published schedule and note sessions you care about. | 8 |
| 5 | Optional: open communication preferences if linked. | Preferences control which channels and categories you hear from — logistics versus promotions. | 8 |
| 6 | Hold on home. | Keep this page bookmarked for policies, venue info, and day-of updates. | 6 |

## Notes for capture

- Auth may vary by branch (Clerk vs magic link). Document the path that works on the seed you use.
- If `/me` requires login, use a dedicated demo attendee storage state.
