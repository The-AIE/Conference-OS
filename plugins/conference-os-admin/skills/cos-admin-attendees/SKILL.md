---
name: cos-admin-attendees
description: >-
  Checks one registration's status over MCP today and performs attendee
  mutations only when the connected ConferenceOS server exposes matching write
  tools: onsite check-in, scholarships, discounts, comps, and group seats. Use when the user
  says "check in this attendee", "manage registrations", "approve a
  scholarship", "hold/reject a scholarship", "create a discount code", "comp a
  ticket", "assign group seats", "send claim links", or "pull the attendee
  list". Not for program, sponsors, messaging, or reports (see the sibling
  cos-admin-* skills).
---

# cos-admin-attendees

Use the connected ConferenceOS MCP server. The current surface exposes only
`get_registration_status`, a one-email-at-a-time read. It does not expose
registration lists, check-in, scholarship, discount, comp, or group-seat
mutations. Those write tools and capability roles are tracked in issue #102.

## Steps

1. Confirm the target event ID.
2. Call `tools/list`. For a current read, use `get_registration_status` only
   when returned and only after the user supplies the exact email address.
3. For a mutation, require a matching write tool. If none is returned, explain
   #102 and stop without claiming success.
4. When a future check-in tool exists, confirm identity when a match is ambiguous.
5. A future scholarship approval may create a comped
   Registration against a chosen ticket pool plus an optional
   AffiliateOrganization quota. Confirm the pool and quota BEFORE approving.
   Process bulk approvals SEQUENTIALLY, one at a time — never in parallel — so
   each sees the prior inventory and quota decrement. A denial can auto-issue a
   single-use consolation discount code; offer it explicitly.
6. For future discount tools, confirm single-use vs
   reusable and any tier scope.
7. For future group/corporate tools, a buyer purchases N seats; assign seats via
   claim links. Confirm seat count and recipients before generating links.
8. Report only the actual tool result. For exports and
   headcount use cos-admin-reports; for confirmations/blasts use
   cos-admin-messaging.

## Guardrails

- Scholarship approvals consume REAL ticket inventory and partner quota —
  confirm the pool and quota before approving, and run bulk approvals strictly
  sequentially.
- Refunds, comps, and discounts are money paths. Require an explicitly exposed,
  authorized tool and confirm with the user before executing.
- PII (dietary, contact, phone) is sensitive — handle minimally and never
  export beyond the event-scoped key's legitimate purpose.
- Never expose attendee data beyond what the registration's consent allows.
