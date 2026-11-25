# Attendee guide

Each ConferenceOS event has public pages under `/events/<event-slug>`. The
organizer decides which pages are enabled, when registration opens, and when
the schedule is published.

![Published ConferenceOS event home](../../public/help/images/1.0/public-event-home.jpg)

_Figure 1 — The event home collects the published event description, date,
location, participation links, sessions, speakers, sponsors, and policies._

## Find event information

Use the link supplied by the event organizer and confirm the event name, dates,
location, and HTTPS domain before entering personal or payment information.
Common public paths include:

- `/events/<event-slug>` — event overview
- `/events/<event-slug>/register` — ticket selection and registration
- `/events/<event-slug>/schedule` — published agenda
- `/events/<event-slug>/speakers` — published speakers
- `/events/<event-slug>/sponsors` — published sponsors
- `/events/<event-slug>/policies` — event policies
- `/events/<event-slug>/scholarships` — scholarship information and application
- `/events/<event-slug>/volunteers` — volunteer opportunities

The header may show only the features the organizer has enabled. A missing link
does not necessarily mean the URL is broken.

## Register

1. Open `/events/<event-slug>/register`.
2. Choose an available ticket type and check its price, format, inventory, and
   sale window.
3. Enter the requested attendee information accurately.
4. If payment is required, complete the hosted Stripe checkout on the expected
   HTTPS domain. ConferenceOS never asks you to send card details by email.
5. Return to the confirmation page and keep the confirmation message or QR code.

Payment availability depends on the event operator's Stripe configuration.
Demo events never create a real checkout session.

![ConferenceOS registration unavailable state](../../public/help/images/1.0/attendee-registration.jpg)

_Figure 2 — Before a sale window opens, or when no eligible inventory is
available, the registration page fails safely with a clear status and links
back to the event and schedule._

If ticket options are unavailable, check the published sale dates or contact
the organizer. Repeated refreshes do not create inventory, and a registration
is not confirmed until ConferenceOS shows a successful result.


## Sharing your details with sponsors

There are two separate choices, both on `/events/<event-slug>/privacy`.

**Badge scans.** Letting a sponsor scan your badge at their booth shares your
name, email, organization, and job title with that sponsor. The badge itself
holds only a code. If you register on the event's site, this is on unless you
turn it off, either with the "Don't share my details when sponsors scan my
badge" box when you register or at any time, including after you check in, on
the privacy page. Once it's off, later badge scans save nothing about you. If
you never made a badge-scan choice but declined or withdrew sponsor sharing
(below), scans stay off too until you turn them on. If you got your ticket
another way, such as a transfer from someone else or an Eventbrite import, you
weren't shown this choice, so scans share nothing until you turn them on from
the privacy page, unless you had already agreed to share your details with
this event's sponsors (below). A badge-scan choice you made always counts over
all of that. Registering again with the box unchecked doesn't undo an earlier
"Don't share". If saving your "Don't share" fails when you register, the event
tries again in the background. To be sure, check the privacy page after you
register and turn badge scans off there if they still show as on.

The privacy page manages the registration under an email your account has
verified (its main address or another one you've verified), so sign in with
the account that has the email on your ticket. A ticket someone else bought
for you is managed by you, not by the buyer.

**Every sponsor, without a scan.** Separately, you can agree to let all of the
event's sponsors receive those details without scanning your badge. This is
optional and off unless you agree, at registration or on the privacy page, and
you can withdraw it there at any time. Once you've withdrawn it there,
checking the box when you register again turns it back on only if you're
signed in with an account that has verified that email; otherwise use the
privacy page. Registering again with the box unchecked doesn't change that.
Leaving the box unchecked on an earlier registration, without withdrawing,
doesn't stop you from checking it later.

Both choices apply to the registration under your own email; turn sharing on
by signing in with the email you registered with. If you bought tickets for
other people, your choices don't change theirs: each person decides for the
registration under their email.

## Use the schedule

After publication, `/events/<event-slug>/schedule` lists public sessions. Use
the track filters and grid/table controls when available. Session detail pages
show the time, room, speakers, and description released by the organizer.
Times are formatted in the event's configured timezone.

![Published ConferenceOS schedule](../../public/help/images/1.0/public-schedule.jpg)

_Figure 3 — The public schedule shows only published sessions and states the
event timezone above the agenda._

A draft schedule is intentionally hidden. Recheck the official event page
before travel because an organizer can update the program.

## Scholarships

If offered, the scholarship page explains categories and the application
window. Submit one complete application, then keep the confirmation. Approval
criteria, timing, and ticket fulfillment belong to the organizer.

## Volunteering

The volunteer page lists eligibility, benefits, open needs, capacity, times,
and locations. A volunteer signup is a request, not an automatic assignment or
ticket. See the [volunteer guide](./volunteer.md).

## Event-day check-in

Bring the registration confirmation or QR code requested by the organizer.
Staff may scan it or search manually. A successful check-in changes the
attendance state; holding a confirmed ticket is not the same as being checked
in.

For a missing record, duplicate badge, transfer, unpaid registration, or
accessibility need, use the event's help desk. Check-in staff cannot override
payment, inventory, or policy decisions.

## Profile and account

Account pages supply contact and public identity information for features
available to your role. Keep the profile current, avoid putting secrets in
profile fields, and use the exact email associated with the registration when
asking for help.

If we added you from a past event or you used more than one email with us, see
[We added you from a past event](./past-event-records.md).

## Reviews

When enabled, attendees can review an event or session. Submit honest,
event-related feedback without private personal information. Organizers may
moderate what becomes public.

## Event recap

After an event, the recap can collect published sessions, highlighted reviews,
slides, and recordings. Only material the organizer releases appears there;
missing or private recordings are intentionally not exposed.

## Get help

Refund, transfer, accessibility, venue, code-of-conduct, and event-policy
decisions belong to the organizer. Use contact information on the event site or
in the confirmation message. Do not send payment details, passwords, or full
identity documents through an unverified support channel.
