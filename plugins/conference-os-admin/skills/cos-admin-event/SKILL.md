---
name: cos-admin-event
description: Reads a deployed ConferenceOS event and venue over MCP today, and performs guarded event-setting mutations only when the connected server exposes matching write tools. Use for event details, dates, venue, branding, publish status, policies, feature flags, or waitlist requests. Never changes code or deployments.
---

# cos-admin-event

Use the connected ConferenceOS MCP server. The current server exposes `get_event_info` and `get_venue_info`; it does not expose event-setting writes. Write tools and capability roles are tracked in issue #102.

Sibling skills: cos-admin-program (speakers/sessions/tracks), cos-admin-sponsors (sponsors/booths), cos-admin-attendees, cos-admin-messaging (notifications), cos-admin-reports.

## Steps

1. Confirm the target event ID. Never assume an event from the hostname or conversation history.
2. Call `tools/list`. For a read, use `get_event_info` or `get_venue_info` only if returned.
3. For a requested mutation, require an explicitly matching write tool. If none is returned, explain that the operation is not available yet (#102) and do not claim a change.
4. When a future write tool is available, read the current value and confirm the exact change.
5. Confirm public status or publish changes explicitly. Create a new version for any future policy mutation; never rewrite a policy version registrants accepted.
6. Report the actual tool result after a successful future write. Do not invent an audit confirmation that the tool did not return.

## Guardrails
- Confirm the target event ID before every call.
- Policy edits are versioned + audited — registrants agreed to a SPECIFIC policy version; never rewrite one in place, always add a new version.
- Status / publish changes are visible to the public — confirm intent first.
- Payment and legal fields are sensitive — confirm before changing them.
- Venue responses can include Wi-Fi credentials and emergency contacts. Return
  those fields only when the operator explicitly needs them.
- If `tools/list` does not expose a mutation, the current server cannot perform it. Do not attribute that solely to permissions and do not force it.
