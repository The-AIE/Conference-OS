# Promoter guide

ConferenceOS protects the promoter home with the `promoter` role. The current page is a limited entry point for organizer-shared reporting, not a complete campaign or ticket-sales dashboard.

## Promoter overview

Open `/promoter` to confirm that your account has promoter access. When available, the page shows how many promoter reports are associated with the signed-in account's email address. It does not currently list those reports, promo-code performance, audience reach, or a reporting workspace; those capabilities are explicitly still under construction.

Use only report links delivered by the event organizer. The organizer controls the event, reporting period, report type, and recipient.

## Open a shared report

A shared report uses a path such as `/reports/<report-token>`. The token grants access without an organizer sign-in, so treat the complete URL like a bearer credential. Send it only through an approved private channel, do not post it publicly, and tell the organizer immediately if it is exposed.

Report data is scoped to the event and period selected by the organizer. Confirm those details before using the figures in campaign summaries or partner updates, and ask the organizer to explain missing or unexpected data.

## Handle attendee data

Promoter access does not grant permission to reuse attendee information for unrelated marketing. Follow the event's privacy and retention rules, limit downloads and forwarding, and keep any personally identifiable information out of public documents and external AI tools.

## Access problems

Promoter access depends on both the signed-in role and, for the current report count, the account email. If the count or a shared report is missing, verify the invited account and report URL with the organizer. Do not guess tokens, request database access, or ask for general organizer privileges as a workaround.
