---
name: cos-admin-reports
description: >-
  Summarizes the event, schedule, speakers, venue, sponsors, FAQ, and individual
  registration-status reads currently exposed by ConferenceOS MCP, and runs
  broader reports or exports only when matching tools exist. Use when the user says
  "run a report", "what's the headcount", "how many checked in", "attendance
  numbers", "export the attendee list", "sponsor report", "vendor roster",
  "scholarship report", or "ticket sales". Not for editing registrations
  (cos-admin-attendees) or sending broadcasts (cos-admin-messaging).
---

# cos-admin-reports

Use the connected ConferenceOS MCP server. The current surface has no report or
export tool and does not expose attendee lists, ticket-sales totals,
scholarships, volunteers, headcount, or vendor rosters. It can summarize only
the seven read tools returned by `tools/list`. Broader report tools are tracked
in issue #102.

## Steps

1. Confirm the target event ID.
2. Call `tools/list` and identify which returned read tools can answer the
   request. Never represent a limited summary as a predefined operational report.
3. If the request needs attendees, ticket sales, scholarships, volunteers,
   headcount, vendors, CSV, or print output, require an explicitly matching
   report/export tool. If absent, explain #102 and stop.
4. When broader report tools exist, pick the requested report: attendees,
   ticket-sales, sponsors, speakers, scholarships, volunteers, Headcount, or Vendors.
   - Headcount = registered vs checked-in per class (Attendee / Vendor /
     Virtual) with the check-in rate and vendor totals.
   - Vendors = the vendor-class roster plus check-in status.
5. Apply only filters supported by the returned tool's input schema.
6. Preview the result set — show row counts and headline numbers — before
   exporting.
7. Export CSV or print only through an exposed tool. Confirm scope before exporting PII-bearing
   rows.
8. Report only returned numbers. For acting on the results, hand off to
   cos-admin-attendees (check-in, comps) or cos-admin-messaging (broadcasts).

## Guardrails

- Reports can contain PII — return only what the event-scoped key and the
  operator's legitimate purpose permit.
- Treat every future CSV as a tracked release of attendee data; do not claim an
  export or audit record exists unless the tool returned it.
- Never share attendee data beyond what consent allows.
- Confirm the target event ID before every call.
