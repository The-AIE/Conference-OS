---
name: cos-admin-messaging
description: >-
  Plans consent-safe email and SMS broadcasts for a deployed ConferenceOS event
  and sends only when the connected MCP server exposes a matching write tool via
  tools/list. Use when the user says "send a broadcast", "text/email attendees",
  "message a segment", "notify vendors", "blast the speakers", "email checked-in
  attendees", "SMS the VIPs", or "announce X to registrants". Not for managing
  registrations (cos-admin-attendees) or running reports (cos-admin-reports).
---

# cos-admin-messaging

Use the connected ConferenceOS MCP server. **Discover capability with
`tools/list`**. Segment reads (when present) may include `list_saved_segments`
and `evaluate_saved_segment`. Broadcast/send write tools may not be exposed —
if they are missing, draft a consent-safe plan and hand it to a human. Do not
claim a message was sent without a successful tool result.

**This is Tier C consent work.** Treat every send as touching real inboxes and
phones. Never invent opt-in.

## Steps

1. Confirm the **target event by name and ID**.
2. Call `tools/list`. Require an explicitly matching audience-preview or
   broadcast write tool before any send. If none is returned, draft the plan
   (audience, channel, body, consent notes) and stop without claiming delivery.
3. Choose the audience: ticket classes filtered by status and checked-in, a
   saved segment (when tools allow), or a hand-picked list. Prefer
   `list_saved_segments` / `evaluate_saved_segment` when returned.
4. Choose the channel: EMAIL, SMS, or BOTH.
5. When tools exist, preview before sending: show total recipient count **and**
   SMS-eligible count (registrations with smsConsent=true and a phone number).
   Surface the message body for approval.
6. Confirm audience size and the exact message with the user, then send through
   the exposed tool only.
7. Report only returned delivery results: per-recipient status, SMS skips for
   missing consent or phone, and whether Twilio was configured.

## Guardrails

- SMS goes **only** to registrations with smsConsent=true **and** a phone
  number — never bypass opt-in. Honor STOP/unsubscribe and consent law.
- Confirm audience size and message before any large send — no accidental
  all-attendee blasts.
- For big email blasts respect deliverability (SPF/DKIM/DMARC, warm-up); a
  cold-domain large blast lands in spam. Flag this before sending.
- Twilio is env-gated and degrades gracefully when unset — email may still
  work. Say SMS is unavailable rather than failing silently.
- Never paste API keys into chat; point at `/organizer/admin/mcp-access` and
  event-scoped key minting.
