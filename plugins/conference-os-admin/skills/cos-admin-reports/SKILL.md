---
name: cos-admin-reports
description: >-
  Summarizes event, schedule, speakers, venue, sponsors, FAQ, segments, and
  individual registration-status reads currently exposed by ConferenceOS MCP via
  tools/list, and runs broader reports or exports only when matching tools
  exist. Use when the user says "run a report", "what's the headcount", "how
  many checked in", "attendance numbers", "export the attendee list", "sponsor
  report", "vendor roster", "scholarship report", or "ticket sales". Not for
  editing registrations (cos-admin-attendees) or sending broadcasts
  (cos-admin-messaging).
---

# cos-admin-reports

Use the connected ConferenceOS MCP server. **Discover capability with
`tools/list`**. Compose summaries only from returned read tools. Broader report
or CSV export tools may be absent — if so, say what you *can* answer from the
current surface and hand off full exports to a human. Never represent a limited
summary as a predefined operational report the server did not produce.

## Steps

1. Confirm the **target event by name and ID**.
2. Call `tools/list` and identify which returned read tools can answer the
   request (commonly `get_event_info`, `list_sessions`, `list_speakers`,
   `get_venue_info`, `list_sponsors`, `search_faq`, `get_registration_status`,
   `list_saved_segments`, `evaluate_saved_segment`).
3. If the request needs attendees lists, ticket sales, scholarships,
   volunteers, headcount, vendors, CSV, or print output, require an explicitly
   matching report/export tool. If absent, explain the gap and stop without
   inventing numbers.
4. When broader report tools exist, pick the requested report and apply only
   filters supported by the returned tool's input schema.
5. Preview the result set — row counts and headline numbers — before exporting.
6. Export CSV or print only through an exposed tool. Confirm scope before
   exporting PII-bearing rows.
7. Report only returned numbers. For acting on results, hand off to
   cos-admin-attendees or cos-admin-messaging when those tools exist.

## Guardrails

- Reports can contain PII — return only what the event-scoped key and the
  operator's legitimate purpose permit.
- Treat every CSV as a tracked release of attendee data; do not claim an export
  or audit record exists unless the tool returned it.
- Never share attendee data beyond what consent allows.
- Confirm the target event ID before every call.
- Never paste API keys into chat; point at `/organizer/admin/mcp-access` and
  event-scoped key minting.
