---
name: cos-admin-attendees
description: >-
  Checks registration status over MCP and performs attendee mutations only when
  the connected ConferenceOS server exposes matching write tools via tools/list:
  onsite check-in, scholarships, discounts, comps, and group seats. Use when the
  user says "check in this attendee", "manage registrations", "approve a
  scholarship", "hold/reject a scholarship", "create a discount code", "comp a
  ticket", "assign group seats", "send claim links", or "pull the attendee
  list". Not for program, sponsors, messaging, or reports (see sibling
  cos-admin-* skills).
---

# cos-admin-attendees

Use the connected ConferenceOS MCP server. **Discover capability with
`tools/list`**. A common read is `get_registration_status` (one email at a
time). Attendee/check-in write tools may not be present on every deployment —
if they are missing, draft the change and hand it to a human. Do not claim a
mutation succeeded without a successful tool call.

## Steps

1. Confirm the **target event by name and ID**.
2. Call `tools/list`. For a current read, use `get_registration_status` only
   when returned and only after the user supplies the exact email address.
3. For a mutation, require a matching write tool. If none is returned, explain
   the gap, draft the intended change, and stop without claiming success.
4. When a check-in tool exists, confirm identity when a match is ambiguous.
5. When a scholarship-approval tool exists, confirm the ticket pool and quota
   **before** approving. Process bulk approvals **sequentially**, one at a time —
   never in parallel — so each sees the prior inventory and quota decrement. A
   denial can auto-issue a single-use consolation discount code; offer it
   explicitly when that path exists.
6. For discount tools, confirm single-use vs reusable and any tier scope.
7. For group/corporate tools, a buyer purchases N seats; assign seats via claim
   links. Confirm seat count and recipients before generating links.
8. Report only the actual tool result. For exports and headcount use
   cos-admin-reports; for confirmations/blasts use cos-admin-messaging.

## Guardrails

- Scholarship approvals consume **real** ticket inventory and partner quota —
  confirm the pool and quota before approving, and run bulk approvals strictly
  sequentially.
- Refunds, comps, and discounts are money paths. Require an explicitly exposed,
  authorized tool and confirm with the user before executing.
- PII (dietary, contact, phone) is sensitive — handle minimally and never
  export beyond the event-scoped key's legitimate purpose.
- Never expose attendee data beyond what the registration's consent allows.
- Never paste API keys into chat; point at `/organizer/admin/mcp-access` and
  event-scoped key minting.
