# FW-06 — Event-day check-in (pilot candidate)

## Meta

| Field | Value |
|---|---|
| **id** | `FW-06` |
| **audience** | Staff / organizer |
| **start route** | `/organizer/events/<slug>/checkin` (or public `/checkin/<slug>` if that is the kiosk path in your seed) |
| **auth** | Admin or check-in role as configured |
| **seed** | Confirmed registration not yet checked in |
| **target length** | 45–60 seconds |
| **pilot** | Strong second pilot after FW-03 |

## Success proof

Registration shows checked-in state after scan or search+confirm.

## Storyboard

| # | On screen | Narration | ~sec |
|---|---|---|---|
| 1 | Check-in app ready. | On event day, check-in turns a confirmed ticket into an attendance record. | 6 |
| 2 | Search by name or show QR scan affordance. | Staff can scan a registration QR code or look people up by name. | 8 |
| 3 | Select the demo attendee. Show ticket type and status. | Confirm you have the right person and ticket type before you check them in. | 8 |
| 4 | Complete check-in action. Status flips to checked in. | A successful check-in updates attendance. Holding a ticket alone is not the same as being checked in. | 10 |
| 5 | Hold on success state. | Attendance-dependent reports and messaging can rely on this state for the rest of the day. | 8 |

## Notes for capture

- Use seeded attendee names that are obviously fake.
- Do not film real badge QR codes from a live event.
- If QR requires camera permissions, prefer search path for automation reliability.
