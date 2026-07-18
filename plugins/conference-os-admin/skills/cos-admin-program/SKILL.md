---
name: cos-admin-program
description: Lists a deployed ConferenceOS event's published sessions and speakers over MCP today, and performs program mutations only when matching write tools are exposed. Use for speaker, session, track, schedule, or CFP-decision requests. Never changes code or deployments.
---

# cos-admin-program

Use the connected ConferenceOS MCP server. The current server exposes `list_sessions` and `list_speakers` for published program data. It exposes no speaker, session, track, schedule-publish, or CFP-decision write tool; those capabilities are tracked in issue #102.

Sibling skills: cos-admin-event (event settings/policies), cos-admin-sponsors, cos-admin-attendees, cos-admin-messaging (notifications), cos-admin-reports.

## Steps

1. Confirm the target event ID.
2. Call `tools/list`. Use `list_sessions` or `list_speakers` only when returned.
3. For any mutation, require a matching write tool from `tools/list`. If absent, explain #102 and stop without claiming success.
4. When future session/track assignment tools exist, read current assignments first.
5. Do NOT double-book a room or time slot — an organizer-side scheduling conflict is a real failure. Verify the slot and room are free before writing.
6. Confirm a future schedule publish before executing because it is public-facing.
7. Confirm a future CFP decision and recipient before executing because it may trigger a notification.
8. Route any speaker notification through cos-admin-messaging — do not fabricate or assume a send here.
9. Report the actual tool result after each write; never fabricate an audit confirmation.

## Guardrails
- Confirm the target event ID before every call.
- Speaker notifications are EMAIL-FIRST; SMS only when the speaker opted in — route through cos-admin-messaging.
- Schedule changes are public — confirm before publishing.
- CFP accept/reject triggers notifications — confirm decision + recipient before committing.
- Never double-book a room or slot; check for conflicts first.
- If `tools/list` lacks the operation, the current server cannot perform it. Do not guess a role or tool name.
