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
`tools/list`**. Common reads: `list_sponsors` (public roster),
`crm_list_pipeline` (deal stages/amounts), `crm_unrenewed_sponsors` (year-over-year
renewals via contact spine). CRM write tools (`crm_set_pipeline_stage`,
`crm_add_note`, `crm_create_task`, `crm_add_tag`) default to **dry-run** — set
`dryRun=false` or `confirm=true` only after human approval.

Sibling skills: cos-admin-event, cos-admin-program, cos-admin-attendees,
cos-admin-messaging, cos-admin-reports.

## Steps

1. Confirm the **target event by name and ID**.
2. Call `tools/list`. Use `list_sponsors` / `crm_list_pipeline` only when returned.
3. For “which 2025 sponsors haven't renewed for 2026”, call
   `crm_unrenewed_sponsors` with `priorYear` / `targetYear` (and event scope).
4. For a mutation, require a matching write tool. If absent, draft the change
   and stop without claiming success.
5. CRM writes are dry-run by default — show the preview, get confirmation, then
   re-call with `dryRun=false` (or `confirm=true`).
6. Check booth/add-on inventory before any assignment; never oversell.
7. Treat attendee-list benefits as consent-gated: entitled tiers and opted-in
   attendees only.
8. Confirm contracts, payment state, and other money changes before a write.
9. Report the actual tool result; never fabricate an audit confirmation.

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
