---
name: cos-admin-event
description: >-
  Reads a deployed ConferenceOS event and venue over MCP, and performs guarded
  event-setting mutations only when the connected server exposes matching write
  tools via tools/list. Use for event details, dates, venue, branding, publish
  status, policies, feature flags, or waitlist requests. Never changes code or
  deployments.
---

# cos-admin-event

Use the connected ConferenceOS MCP server. **Discover capability with
`tools/list`** — do not assume a fixed tool list. Typical event tools (when the
principal's role allows) include reads such as `get_event_info` /
`get_venue_info` and writes such as `update_event` / `upsert_faq`. If a write
tool is missing, draft the change for a human instead of claiming success.

Sibling skills: cos-admin-program, cos-admin-sponsors, cos-admin-attendees,
cos-admin-messaging, cos-admin-reports. Lifecycle: cos-run-launch (new event to
publish checklist).

## Steps

1. Confirm the **target event by name and ID**. Never infer the event from the
   hostname or conversation history alone.
2. Call `tools/list`. For a read, use only tools that appear in the result
   (commonly `get_event_info`, `get_venue_info`).
3. For a requested mutation, require an explicitly matching write tool from
   `tools/list`. If none is returned, explain the limitation, draft the intended
   change, and hand it to a human. Do not invent success.
4. When a write tool is available, read the current value first, show a dry-run
   of the exact patch, and get explicit confirmation before calling the tool.
5. Confirm public status or publish changes explicitly. Create a new version for
   any policy mutation; never rewrite a policy version registrants accepted.
6. Report the actual tool result after a successful write. Do not invent an
   audit confirmation the tool did not return.

## Guardrails

- Confirm the target event ID before every write.
- Policy edits are versioned + audited — registrants agreed to a **specific**
  policy version; never rewrite one in place.
- Status / publish changes are visible to the public — confirm intent first.
- Payment and legal fields are sensitive — confirm before changing them.
- Venue responses can include Wi-Fi credentials and emergency contacts. Return
  those fields only when the operator explicitly needs them.
- Never instruct the user to paste an API key into chat. Point them at
  `/organizer/admin/mcp-access` and event-scoped key minting on their deployment.
- If `tools/list` does not expose a mutation, the current principal/server
  cannot perform it. Degrade to draft + human handoff.
