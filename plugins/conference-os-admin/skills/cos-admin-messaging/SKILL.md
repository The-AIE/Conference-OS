---
name: cos-admin-messaging
description: >-
  Plans consent-safe email and SMS broadcasts for a deployed ConferenceOS event
  and sends only when the connected MCP server exposes a matching write tool. Use when the user
  says "send a broadcast", "text/email attendees", "message a segment",
  "notify vendors", "blast the speakers", "email checked-in attendees", "SMS
  the VIPs", or "announce X to registrants". Not for managing the
  registrations themselves (cos-admin-attendees) or running reports
  (cos-admin-reports).
---

# cos-admin-messaging

Use the connected ConferenceOS MCP server. The current server exposes no
broadcast, segment, email, or SMS tools. Messaging writes are tracked in issue
#102. This is Tier C consent work: treat every future send as touching real
inboxes and phones.

## Steps

1. Confirm the target event ID.
2. Call `tools/list`. Require an explicitly matching audience-preview or
   broadcast write tool. If none is returned, explain #102 and stop without
   claiming that a message was sent.
3. Choose the audience: either ticket "classes" (ticket types, including vendor
   classes) filtered by status and checked-in, OR a hand-picked list of
   individuals. Pull segments with cos-admin-reports when helpful.
4. Choose the channel: EMAIL, SMS, or BOTH.
5. When future tools exist, preview before sending: show the total recipient count AND the SMS-eligible
   count (registrations with smsConsent=true and a phone number). Surface the
   message body for approval.
6. Confirm audience size and the exact message with the user, then send through
   the exposed tool.
7. Report only returned delivery results: per-recipient status, plus how many SMS recipients were
   skipped for missing consent or phone, and whether Twilio was configured.

## Guardrails

- SMS goes ONLY to registrations with smsConsent=true AND a phone number —
  never bypass opt-in. Honor STOP/unsubscribe and consent law.
- Confirm audience size and message before any large send — no accidental
  all-attendee blasts.
- For big email blasts respect deliverability (SPF/DKIM/DMARC, warm-up); a
  cold-domain 2k blast lands in spam. Flag this before sending.
- Twilio is env-gated and degrades gracefully when unset — email still works.
  Say SMS is unavailable rather than failing silently.
