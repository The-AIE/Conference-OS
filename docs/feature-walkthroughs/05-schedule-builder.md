# FW-05 — Schedule builder and publish

## Meta

| Field | Value |
|---|---|
| **id** | `FW-05` |
| **audience** | Organizer |
| **start route** | `/organizer/events/<slug>/schedule` |
| **auth** | Clerk admin |
| **seed** | Demo event with rooms/tracks and at least one draft session |
| **target length** | 75–90 seconds |

## Success proof

Schedule shows a placed session in a room/time slot; publish control reflects published state or a clear draft→publish transition.

## Storyboard

| # | On screen | Narration | ~sec |
|---|---|---|---|
| 1 | Schedule builder board. | The schedule builder is where the program becomes a real grid of rooms and times. | 6 |
| 2 | Show tracks or rooms column; open or highlight tray of unscheduled sessions if present. | Pull sessions from your accepted program into rooms. Keep drafts private until you are ready. | 10 |
| 3 | Place or open a session card; show time and room. | Assign room and time carefully. Double-booking guards and lint panels help catch conflicts. | 12 |
| 4 | Briefly open session detail if modal exists (title, speakers). | Session details drive the public schedule and speaker pages. | 8 |
| 5 | Point at lint or validation panel if visible. | Resolve lint issues before you publish — collisions and missing rooms are cheaper to fix now. | 8 |
| 6 | Publish control: publish (or show already published state). | Public schedule pages stay in a coming-soon state until you publish. | 8 |
| 7 | Optional: open `/events/<slug>/schedule` signed out. | Always verify the signed-out public schedule matches what you intended. | 10 |

## Notes for capture

- Prefer demo data already partially built so the video does not spend 60s typing titles.
- Zoom on drag-and-drop if motion is clear; otherwise click-to-edit is fine.
