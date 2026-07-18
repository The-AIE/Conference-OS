---
name: cos-admin-sponsors
description: Lists a deployed ConferenceOS event's sponsors and tiers over MCP today, and performs sponsor-program mutations only when matching write tools are exposed. Use for sponsor rosters, tiers, add-ons, booths, benefits, contracts, or payment-state requests. Never changes code or deployments.
---

# cos-admin-sponsors

Use the connected ConferenceOS MCP server. The current server exposes `list_sponsors`; it does not expose sponsor mutations. Write tools and role filtering are tracked in issue #102.

Sibling skills: cos-admin-event (event settings), cos-admin-program, cos-admin-attendees (consent status), cos-admin-messaging, cos-admin-reports.

## Steps

1. Confirm the target event ID.
2. Call `tools/list`. Use `list_sponsors` only when returned.
3. For a mutation, require a matching write tool. If absent, explain #102 and stop without claiming success.
4. When future sponsor mutation tools exist, confirm the requested record and values first.
5. Check booth/add-on inventory before any future assignment; never oversell.
6. Treat attendee-list benefits as consent-gated: entitled tiers and opted-in attendees only.
7. Confirm contracts, payment state, and other money changes before a future write.
8. Report the actual tool result; never fabricate an audit confirmation.

## Guardrails
- Confirm the target event ID before every call.
- Tier / add-on / booth inventory is limited. Require the future tool to return
  a successful inventory-safe result; never assume capacity or oversell.
- The attendee-list benefit is consent-gated — opted-in attendees only, entitled tiers only; never share non-consented attendee data.
- Contracts + payment gating are sensitive — confirm before changing money or contract state.
- If `tools/list` does not expose a mutation, the current server cannot perform it. Do not guess a role or tool name.
