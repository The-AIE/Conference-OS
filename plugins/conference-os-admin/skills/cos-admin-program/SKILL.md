---
name: cos-admin-program
description: >-
  Lists a deployed ConferenceOS event's sessions and speakers over MCP, and
  performs program mutations only when matching write tools appear in
  tools/list. Use for speaker, session, track, schedule, or CFP-decision
  requests. Prefer cos-run-cfp / cos-run-schedule for full lifecycle batches.
  Never changes code or deployments.
---

# cos-admin-program

Use the connected ConferenceOS MCP server. **Discover capability with
`tools/list`**. Depending on role, the surface may include reads
(`list_sessions`, `list_speakers`, `list_cfp_submissions`) and writes
(`update_speaker`, `create_speaker`, `unlink_speaker_from_session`,
`set_cfp_status`, `create_session`, `update_session`). Never
assume a tool exists until `tools/list` returns it.

Sibling skills: cos-admin-event, cos-admin-sponsors, cos-admin-attendees,
cos-admin-messaging, cos-admin-reports. Lifecycle: cos-run-cfp, cos-run-schedule.

## Steps

1. Confirm the **target event by name and ID**.
2. Call `tools/list`. Use only returned tools for reads and writes.
3. For any mutation, require a matching write tool. If absent, draft the change
   and hand it to a human — do not claim success.
4. Before session/track assignment writes, read current assignments first.
5. Do **not** double-book a room, time slot, or speaker. Verify conflicts before
   writing (or use cos-run-schedule for a full grid pass).
6. Confirm schedule publish before executing because it is public-facing.
7. Confirm a CFP decision and recipient before executing — accept/decline/
   waitlist may email the speaker (`notify` defaults true on `set_cfp_status`).
   Prefer cos-run-cfp for batch decisions with rubric + dry-run.
8. Route speaker notifications through cos-admin-messaging when a send tool
   exists; do not fabricate a send.
9. To build a panel or add a co-presenter, call `create_speaker` once per
   person with `dryRun: true` first, confirm the lineup with the organizer,
   then write. `created: false` means that person is already listed.
10. Report the actual tool result after each write; never fabricate audit proof.

## Guardrails

- Confirm the target event ID before every write.
- Speaker notifications are EMAIL-FIRST; SMS only when the speaker opted in —
  route through cos-admin-messaging when that surface exists.
- Schedule changes are public — confirm before publishing.
- CFP accept/reject can trigger notifications — confirm decision + recipient
  before committing.
- Never double-book a room or slot; check for conflicts first.
- Never paste API keys into chat; use `/organizer/admin/mcp-access` and
  event-scoped key minting.
- If `tools/list` lacks the operation, degrade to draft + human handoff.
