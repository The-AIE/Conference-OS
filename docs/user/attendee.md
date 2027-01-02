# Attendee guide

Each ConferenceOS event has public pages under `/events/<event-slug>`. The
organizer decides which pages are enabled, when registration opens, and when
the schedule is published.

![Published ConferenceOS event home](../../public/help/images/1.0/public-event-home.jpg)

_Figure 1 — The event home collects the published event description, date,
location, participation links, sessions, speakers, sponsors, and policies._

## Switch between portals

Open your account menu or visit `/profile` to see your speaker portal,
review queues and sponsorships. When you have several destinations, use
**Switch portal** beside your account photo. Choose the company and event
you want to manage. If you manage multiple sponsorships for that company at
the same event, open its link and choose a sponsorship by number, tier or
booth. Booth representatives need sponsor administrator access to open a
full sponsorship.

If you see **Choose where to go** after signing in, select a portal or open
your profile. This screen leaves your records unchanged. Opening an event
review queue can link your invitation to your account. Opening your profile
can link registrations, proposals and speaker records that match a verified
email address.

Your profile shows current review queues. It no longer displays the total
number of proposals you have scored. Past reviews do not grant access to
a queue after an assignment ends.

Each portal checks your access when you visit. If an organizer removes one
sponsorship, its bookmark stops working unless you still have another grant
for it. Your other sponsorships, proposals, reviews and conflict restrictions
stay in place.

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

Long event names wrap within the registration page on phones. You can complete
registration while leaving the optional marketing cookie choice undecided.
From group seat management, **View Schedule** opens the complete event site.

![ConferenceOS registration unavailable state](../../public/help/images/1.0/attendee-registration.jpg)

_Figure 2 — Before a sale window opens, or when no eligible inventory is
available, the registration page fails safely with a clear status and links
back to the event and schedule._

If ticket options are unavailable, check the published sale dates or contact
the organizer. Repeated refreshes do not create inventory, and a registration
is not confirmed until ConferenceOS shows a successful result.

Unpaid invoice and group orders reserve seats for up to 60 minutes. The invoice payment deadline does not extend that reservation. After the hold expires, ticket confirmation depends on availability; contact the organizer before paying an old invoice. Paid group seats remain reserved for invitees, subject to the claim deadline.

## Verify contact details

For a free ticket, registration is complete when the confirmation page appears.
Open the verification link in your inbox to trigger the confirmation email.
Save your confirmation ID so the organizer can help if the message does not arrive.

Open your signed confirmation link to check verification status, resend an email
or SMS, or submit a phone code. A registration ID alone does not authorize these
actions. This works while signed out even if you registered with an account.
The signed confirmation cookie works in the same browser. Signed-in attendees
must match the registration account or its email using a verified account email.
If your signed-in account does not match, the confirmation page asks you to sign
out and reopen the link, or sign in with a matching account, before showing the
verification and transfer controls. If your sign-in identity cannot be resolved,
these actions stay unavailable until your identity can be checked.
A ticket transfer invalidates the previous holder’s confirmation link and cookie.
Verification status responses mask the email username and show only the last
four phone digits. Resends are limited to five requests per minute per IP,
shared between email and SMS. Each registration, current ticket holder, and channel also requires one
minute between issuance attempts and allows five attempts in a 24-hour window
starting with the first attempt. Initial verification issuance counts toward this
cap; failed or unavailable delivery also consumes an attempt. Concurrent requests denied by the cooldown do not consume daily capacity.
A ticket transfer gives the new holder fresh cooldown and daily windows.

## Transfer a ticket

Request a transfer link from your signed confirmation page, or sign in as the
registration owner. A registration ID alone cannot request a transfer email.
When transfers are enabled and the ticket is eligible, use the transfer link sent
to the current attendee email. Acceptance assigns the ticket to the recipient and
replaces the QR credential. Checked-in tickets cannot be transferred.

The recipient starts without the previous holder's registration answers, directory
profile, session signups, messages, contact connections, or attendance evidence.
Previous phone/email verification and SMS consent are cleared. Contact the
organizer to provide your own dietary or accessibility requirements. Account-level
karma, achievement badges, and communication preferences remain with their
original identity.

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

Session reservation attempts are limited to ten per minute per IP address.
If you see “Too many requests. Try again in a minute.”, wait a minute before
retrying. This message also appears when the rate limiter is unavailable.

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

### Confirmation links after a ticket transfer

Completing a ticket transfer invalidates confirmation links and confirmation cookies
issued for earlier holders. Those links can no longer show the new holder's details
or authorize contact verification. Confirmation links for tickets that have never
been transferred keep their existing expiry. If you receive a transferred ticket,
use a confirmation link issued for your current registration, rather than a link
forwarded by the previous holder.

After upgrading to this protection, older-format confirmation links for tickets
that were already transferred also need replacement, even if held by the current
attendee. Registration recovery emails provide a link for the current holder.

### Joining virtual sessions

To open a live virtual session, register for the event and sign in with the
account linked to your confirmed registration. The session page loads your
join link after checking that registration; event staff and site administrators
can also join. An anonymous visit or a standalone webinar signup does not
unlock the live room. Published recordings remain available after the session
ends without requiring registration.


### Attendee directory and messages

When enabled, `/events/<event-slug>/directory` is available to signed-in attendees
with a confirmed or checked-in registration for that event, event owners and administrators,
and site administrators. Signing up for an account or another event is insufficient.
Only visible profiles attached to confirmed or checked-in registrations appear.
Checking in preserves directory, profile settings, QR connection, and messaging access.
Pending, unclaimed group-reserved, cancelled (including fully refunded), and disputed
registrations cannot appear or send or receive new peer messages.
Ticket transfer removes the former holder's profile and messaging history; the
former holder loses directory access unless they have another confirmed or checked-in registration
or staff access.

Hiding your directory profile stops new incoming peer messages. The **Existing
two-way conversations only** policy requires an earlier message in each direction
within that event; failed or blocked attempts do not count. A one-sided message or
a directory/QR connection alone is insufficient. Both people must allow messages
while establishing that exchange before switching to this policy.

Profile links must use HTTPS. Directory photos must use an allowed UploadThing
host (`utfs.io` and its subdomains, `uploadthing.com` and its subdomains, or an
`ufs.sh` subdomain). Unsafe older links and photos are omitted from public cards;
this can also hide an external account avatar. Replace them in directory settings
with a permitted URL. These rules apply after upgrading without a data migration.


### Payment after a seat hold expires

A captured group card payment is settled as a whole order. If all seats and any discount uses are still available, the order is reinstated. Otherwise the order is cancelled and a full refund is requested. A cancelled order does not mean that the refund has succeeded: the organizer activity records whether it succeeded, is pending, or failed and needs manual reconciliation. Contact the organizer before paying again. Duplicate payment deliveries do not create duplicate refunds.

Opening a new group card checkout requires at least 32 minutes left on the hold (Stripe requires 30 minutes, plus a transport margin). An existing open checkout can be reopened until the hold expires; refusing a new checkout does not release a valid hold.

For invoices, the organizer's **Mark paid** action rechecks released seats and discount uses. If either is unavailable, it leaves the invoice outstanding and explains why. This action records payment; it does not charge or refund a bank transfer. Reconcile any money received outside ConferenceOS before retrying.
