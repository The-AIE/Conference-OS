---
name: cos-admin-sponsors
description: >-
  Lists a deployed ConferenceOS event's sponsors and tiers over MCP, and
  performs sponsor-program mutations only when matching write tools appear in
  tools/list. Use for sponsor rosters, tiers, add-ons, booths, benefits,
  contracts, or payment-state requests. Never changes code or deployments.
---

# cos-admin-sponsors

Use the connected ConferenceOS MCP server. **Discover capability with
`tools/list`**. A common read is `list_sponsors`. Sponsor mutation tools may
not be present yet — if they are missing, draft the change and hand it to a
human. Do not claim a mutation succeeded without a successful tool call.

Sibling skills: cos-admin-event, cos-admin-program, cos-admin-attendees,
cos-admin-messaging, cos-admin-reports.

## Steps

1. Confirm the **target event by name and ID**.
2. Call `tools/list`. Use `list_sponsors` only when returned.
3. For a mutation, require a matching write tool. If absent, draft the change
   and stop without claiming success.
4. When sponsor mutation tools exist, confirm the requested record and values
   first; show a dry-run for batch changes.
5. Check booth/add-on inventory before any assignment; never oversell.
6. Treat attendee-list benefits as consent-gated: entitled tiers and opted-in
   attendees only.
7. Confirm contracts, payment state, and other money changes before a write.
8. Report the actual tool result; never fabricate an audit confirmation.

## Guardrails

- Confirm the target event ID before every write.
- Tier / add-on / booth inventory is limited. Require a successful
  inventory-safe tool result; never assume capacity or oversell.
- The attendee-list benefit is consent-gated — opted-in attendees only,
  entitled tiers only; never share non-consented attendee data.
- Contracts + payment gating are sensitive — confirm before changing money or
  contract state.
- Never paste API keys into chat; point at `/organizer/admin/mcp-access` and
  event-scoped key minting.
- If `tools/list` does not expose a mutation, degrade to draft + human handoff.
