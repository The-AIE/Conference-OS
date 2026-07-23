# FW-09 — Reports and exports

## Meta

| Field | Value |
|---|---|
| **id** | `FW-09` |
| **audience** | Organizer |
| **start route** | `/organizer/events/<slug>/reports` |
| **auth** | Clerk admin |
| **seed** | Demo event with enough registrations for a non-empty report |
| **target length** | 45–60 seconds |

## Success proof

A report view or library entry renders with event-scoped data; optional tokenized share link UI is shown without leaking the raw token in public narration (mask URL).

## Storyboard

| # | On screen | Narration | ~sec |
|---|---|---|---|
| 1 | Reports library / dashboard. | Reports stay scoped to the event you are operating. | 5 |
| 2 | Open a registration or revenue-style report. | Pick a report, review the numbers, and export only what you need. | 10 |
| 3 | Show export or print control if present. | Exports are for the people running this event — handle attendee data per your privacy policy. | 8 |
| 4 | If shared links exist, open share UI with token masked. | A tokenized report link is a bearer credential. Share it only with the intended recipient and revoke it if exposed. | 12 |
| 5 | Hold on report summary. | Use reports for day-of decisions, not as a general dump of every field you never needed. | 6 |

## Notes for capture

- Mask shared URL tokens and emails in tables.
- Prefer demo aggregates over real production exports.
