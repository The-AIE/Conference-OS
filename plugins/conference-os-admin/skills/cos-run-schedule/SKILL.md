---
name: cos-run-schedule
description: >-
  Lifecycle workflow: turn accepted talks into a conflict-aware ConferenceOS
  schedule grid. Uses list_sessions / list_speakers / list_cfp_submissions when
  available, then create_session / update_session only after a dry-run diff of
  every create/update is confirmed. Checks speaker double-booking, room
  capacity vs expected draw, track balance, back-to-back topic collisions, and
  breaks/meals. Use when the user says "build the schedule", "room the talks",
  "place sessions", or "run schedule".
---

# cos-run-schedule — accepted talks to a conflict-free grid

Workflow skill for the **organizer skills library**. Sequence + gates, not
single-row CRUD (use cos-admin-program for one-off session edits).

## Companions (edit without forking this skill)

| File | Purpose |
|------|---------|
| `constraints.md` | Hard/soft rules, block sizes, capacity thresholds, day template |

## Required capability (discover at runtime)

1. Call `tools/list`.
2. **Reads:** `list_sessions`, preferably `list_speakers`; optionally
   `list_cfp_submissions` (status ACCEPTED/CONFIRMED) and `get_event_info` /
   `get_venue_info` for dates and rooms context.
3. **Writes:** `create_session` and/or `update_session` (event_admin or
   higher). If writes are missing, produce the proposed grid + conflict report
   as a human handoff — **never claim the schedule was written**.

## Steps

1. **Name the event.** Confirm target event **by name and ID**. Refuse writes
   without an explicit event target.
2. **Discover tools.** Call `tools/list`. State capability from that result.
3. **Load companions.** Read `constraints.md`. Confirm any organizer overrides
   to hard/soft rules before optimizing.
4. **Inventory.**
   - Load existing sessions via `list_sessions`.
   - Load accepted talks (CFP ACCEPTED/CONFIRMED and/or sessions missing
     rooms/times). Ask the organizer for room list and capacities if the tools
     do not return them.
   - Lock immovable blocks first: keynotes, meals, registration, all-hands
     breaks (from `constraints.md` day template or organizer input).
5. **Draft placement.** Assign room + start/end per session. Respect format
   lengths and room flags from constraints.
6. **Conflict checks (all of these):**
   - Speaker double-booking (including co-speakers when listed)
   - Room capacity vs expected draw (or labeled assumptions)
   - Track balance across parallel slots (soft unless organizer hardens it)
   - Back-to-back same-topic / near-duplicate collisions
   - Missing breaks/meals under minimums
   - Room-turn and speaker transit minima from `constraints.md`
7. **Dry-run gate (hard stop).** Present:
   - Full proposed create/update list (field-level diff vs current state)
   - Conflict report with proposed fixes (do **not** auto-drop sessions)
   - **No `create_session` / `update_session` until the human confirms the
     dry-run** (or a named subset).
8. **Write.** Apply confirmed creates/updates one at a time. Prefer draft
   (`isPublished=false`) unless the human explicitly approves publish. Re-check
   conflicts after each write if the tool surface does not enforce them.
9. **Summarize.** Sessions created/updated, remaining conflicts, publish state.

## Judgment calls

- **No silent moves or drops.** Resolving a double-book by deleting a talk
  without asking is a failure. List options; human chooses.
- **High-draw in small room.** Flag when draw exceeds comfort fill from
  constraints; propose room swaps.
- **Constraint fights.** When two hard rules conflict, escalate with both
  rules named. Do not pick a winner alone.
- **Missing write tools.** Deliver schedule proposal + conflicts as the
  handoff. Do not claim ConferenceOS was updated.

## Guardrails

- Confirm target event ID before every write.
- Never paste API keys into chat. Point at `/organizer/admin/mcp-access` and
  event-scoped key minting (`mcp` scope; event_admin for session writes).
- Public schedule publish is a separate confirm from draft placement.
