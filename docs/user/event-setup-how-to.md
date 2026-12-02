# Event setup and publishing how-to

This chapter explains how an organizer turns a new ConferenceOS event into a
safe public event site. It covers the event record, settings, branding, venue,
public-page sections, navigation, tickets, policies, and the final signed-out
check. Use the [organizer guide](./organizer.md) for the shorter lifecycle
overview.

![ConferenceOS organizer event overview](../../public/help/images/1.0/organizer-event-overview.jpg)

_Figure 1 — The event overview is the control point for readiness, current
event scope, registration, program, attendance, and budget signals._

## Understand what event setup controls

An event record is the scope boundary for almost everything in ConferenceOS:
public pages, registrations, tickets, CFP submissions, sessions, sponsors,
messages, reports, and CRM activity. Its slug becomes part of the public URL,
and its timezone controls how program times are presented.

Event setup does not deploy ConferenceOS, connect provider credentials, write
legal policy for you, or make unfinished content safe to publish. Those remain
operator or owner responsibilities.

## Create an event

**Before you start:** decide the working event name, URL slug, start and end
dates, timezone, event type, format, and whether a venue already exists.

1. Sign in as a site admin or authorized organizer.
2. Open `/organizer/events` and select **Create Event**.
3. Enter the **Event name** and review the generated **URL slug**. Prefer a
   short, stable slug; changing it later changes the public route.
4. Add the description, start date, and end date.
5. Choose the event type and **In person**, **Virtual**, or **Hybrid** format.
6. Keep the status at **Draft** while setup is incomplete. **Coming Soon**
   also stays closed to anonymous visitors; publish to open public pages.
7. Select an existing venue if appropriate, then create the event.
8. Confirm that the workspace header shows the correct event before continuing.

**Expected result:** ConferenceOS creates one event workspace at
`/organizer/events/<event-slug>` and one public route at
`/events/<event-slug>`. The public route may still hide draft content.

## Configure event details and visibility

Open **Operations → Settings**. Settings are grouped into sections so that
identity, publication, presentation, operational rules, and integrations do
not have to be changed together.

1. In **Event Details**, verify name, slug, description, dates, timezone,
   format, contact details, and approved external links.
2. In **Visibility**, choose the lifecycle state appropriate to the event.
3. Save one section before leaving it. A successful toast or refreshed value is
   the confirmation; typing into a field is not.
4. Open the public URL in a signed-out window. Confirm that draft-only content
   and organizer controls are not exposed.

Do not use **Published** as a substitute for completing the readiness work.
Publishing changes public visibility; it does not validate prices, inventory,
policy content, links, provider configuration, or schedule quality.

Event pages, downloads, APIs and share images require a published/completed public event, an unlock cookie on a published/completed event, or event staff access. Shipped static assets remain public.
Without staff or capability access, missing/unpublished/private-without-password events and unmapped custom domains return identical empty, non-cacheable 404s. Their access pages are also hidden. Published password prompts show only “Private event”, password instructions, “Access password” and “Continue”; no branding, social links, content, custom markup or trackers.
Issued capabilities authorize only their resource, regardless of publication. They omit the event shell and trackers and never unlock neighboring pages. Tokenless group registration keeps the full shell; creating an order opens its management page without trackers. **View Schedule** returns to the full event site. Crossing these shell boundaries reloads the document. Shared-report and group-order management links **do not expire**. The table covers bearer access; owner/staff paths have separate authorization.

| Capability | Token | Checks | Visible resource |
| --- | --- | --- | --- |
| Invitation claim | 32 random bytes, base64url; stored SHA-256 | Shape/hash, event, suppression, prior registration, expiry **when set**. | Invitation, passes, questions. |
| Sponsor comp claim | 32 random bytes, base64url; stored SHA-256 | Shape/hash, event, ALLOCATED/SENT state, expiry **when set**. | Comp claim, sponsor, pass, questions. |
| Reviewer invitation | HMAC invitation | Signature/shape/TTL, event/reviewer, stored invitation ID, expiry, revocation and use. The page supports already-accepted invitations; the request gate rejects used invitations. | Acceptance. |
| Reviewer queue | HMAC session cookie | Signature/TTL, event, reviewer not REMOVED. | Event and review queue. |
| Group-seat invitation | Prisma `cuid()` default; no creation override | Lookup/event, unused, unrevoked, future `claimExpiresAt`, GROUP_RESERVED registration, ACTIVE order, PAID payment. | Seat claim, pass, questions. |
| Group-order management | 32 random bytes, hex (`generateAccessToken()`) | `accessToken` and event ID. **No expiry, revocation or order-state admission check.** `claimExpiresAt` limits seat claims only. | Event name/date, order/payment state, purchaser email, seats, claim links. |
| Media resources/download | UUID | Shape/lookup, event, APPROVED, not revoked. No expiry. | Press kit/downloads. |
| Directory connect | 32 random bytes, base64url | Shape, active token, event, active owner registration; directory feature and viewer eligibility. No token expiry. | Event/connect flow; eligible registrants get a privacy-filtered card. |
| Embedded schedule | 24 random bytes, base64url | Lookup, SCHEDULE kind, enabled, allowed origin/referrer host **or** IP CIDR, schedule not DRAFT. No expiry. | Generic title until authorized; then event title and published sessions within event dates. |
| Shared report | Organizer: 32 random bytes, hex; schema default: `cuid()` | Lookup and resolved event slug. **No expiry/revocation check or `expiresAt` field.** | Event, stored report, promoter name/email, print control. |
| Ticket confirmation | Event-bound HMAC | Signature/expiry/event, registration event and transfer generation. PENDING shows processing; only CONFIRMED shows ticket details. | Confirmation; contact/transfer controls check owner/capability separately. |
| Phone verification/resend | Confirmation HMAC or authenticated owner; verification also requires SMS code | Event/registration, current transfer generation, rate limits, SMS consent, code hash/expiry. Resend checks configuration, consent and issuance limits. | Verification/resend result. |
| Email verification | Random base64url; stored SHA-256 | GET loads event metadata and passes token; gate checks shape, event-scoped hash and future expiry. Action checks rate/BotID and token. | Outcome and confirmation link on success. |
| Ticket transfer | 32 random bytes, base64url; stored SHA-256 | Shape/hash, event, expiry, transfers enabled, deadline, CONFIRMED, not checked in. | Transfer form or unavailable state. |
| Completed transfer receipt | Original token, hashed | REGISTRATION_TRANSFERRED audit record and event-bound registration. No receipt expiry. | Receipt; cannot repeat transfer. |

Unsubscribe links and signed webhooks retain their separate checks.
Without staff access, unpublished events refuse anonymous registration, group claims without an invitation token, volunteer interest, public pages (including save-the-date and notify), and demo previews, even with a previously issued password unlock. Media, media-partner and scholarship confirmation pages have application IDs or delivery flags, not bearer-token authorization, and also stay closed.
Changing the event password invalidates earlier unlock cookies. When rate limiting is enabled, the form allows ten attempts per event/client address in fifteen minutes (shared database buckets in production; in-memory buckets locally, in tests and previews). Configure `EVENT_ACCESS_SECRET` (or `NEXTAUTH_SECRET` / `CLERK_SECRET_KEY`) outside development.

## Receive registration and CFP emails

Open **Operations → Settings → Email notifications** for the event.

1. Enter up to 10 recipient email addresses, separated by commas or new lines.
   Choose team members authorized to receive attendee and speaker details.
2. Enable **New registrations**, **New CFP submissions**, or both.
3. Select **Save email notifications** and wait for the saved confirmation.

Each recipient receives a separate email. Registration alerts cover confirmed
ticket seats (including group seats, invitations, sponsor tickets and imports)
and webinar signups. Pending and canceled registrations do not trigger alerts.
Each new CFP proposal generates its own alert.

Each option starts with records created after it is enabled; earlier records
are not backfilled. Notifications are checked about once a minute and temporary
delivery failures are retried in the background. Email delivery and the site's
background jobs must be configured for notifications to arrive. The settings
page displays a notice when email delivery is not configured.

Save with an option switched off to stop those notifications. Re-enabling it
starts with new records from that point. Editing the recipient list while an
option remains enabled preserves its original start time. Recipient addresses
are hidden from demo visitors, who cannot change these settings.

## Apply branding and build the public page

**Branding & Theme** controls event presentation. **Public page** controls the
content blocks and their order. Organization-wide branding may supply defaults,
but event settings remain the version visitors see for this event.

1. Add the approved event logo, hero image, colors, and public links.
2. Preview text and images at desktop and mobile widths. Keep important text
   out of image-only assets so assistive technology can still reach it.
3. Open **Public page** and review every available section.
4. Show only sections whose content is ready. Reorder sections with the move
   controls or drag handle, then wait for the save result.
5. Configure the hero call to action and confirm it points to the intended
   event-scoped destination.
6. Review attendee-organization logos and other public assets for permission,
   accuracy, and event scope.
7. Open `/events/<event-slug>` signed out and follow every visible link.

![Published ConferenceOS event home](../../public/help/images/1.0/public-event-home.jpg)

_Figure 2 — The signed-out event home is the final truth for what attendees can
see: public description, dates, participation paths, program, partners, and
policies._

**Expected result:** the public page shows only enabled sections in the saved
order. Hiding a section removes its landing-page presentation; it does not
delete the underlying records.

## Configure header and footer navigation

Use **Operations → Navigation** when the event needs links beyond the standard
generated public navigation.

1. Review the existing event-header items and footer columns.
2. Add only approved HTTPS or event-local links.
3. Give each link a short label that describes its destination.
4. Put registration, schedule, speaker, sponsor, travel, and policy links in a
   predictable order.
5. Save and test the header and footer signed out on both desktop and mobile.

Navigation changes where visitors can click; they do not publish a draft
schedule, open registration, or make a private organizer route public.

The bundled `config/examples/site-chrome.example.json` uses ConferenceOS marks,
fictional partner logos and reserved example links. Replace its destinations
with your event URLs when configuring a real installation.

## Manage the shared venue, room, and booth-layout library

Example Hall uses original fictional Orbital Assembly Hall SVG illustrations.
Its 50 illustrative booths remain separate from the optional 16-space CSV import:
`npx tsx scripts/seed-orbital-booths.ts --event-slug=example-conf-2027 --venue-name="Example Hall"`
previews changes; add `--apply` to write the two CSV layouts. Plaza is floor 1
(display order 0), and Loft is floor 2 (display order 1).
Use venue-approved plans and inventory for a real event.

Use **Venues** in the sitewide organizer navigation for reusable physical
locations that can support multiple events.

1. Add or open the venue and confirm its public name, address, city, region,
   postal code, and country.
2. Expand the venue and add rooms using attendee-facing names, room type, and
   realistic hard and soft capacities.
3. Add booth layouts only when the venue has an approved sponsor-expo plan;
   verify layout name, booth count, and identifiers against the physical map.
4. Edit a shared venue or room only after checking which events rely on it.
5. Before deleting a venue, room, or layout, verify the selected row and review
   its historical and future event use; some confirmation prompts are generic
   and do not repeat the record name.

The venue library is installation-wide. Selecting a venue for one event still
happens in that event's Settings. Use the dedicated Wi-Fi and emergency-contact
fields only for approved event operations; do not put private contracts,
building access codes, or unrelated provider credentials into venue free-text
fields.

## Configure venue, rooms, travel, and offsite locations

1. Open **Venue & Rooms** in Settings and select or create the correct venue.
2. Add rooms with attendee-facing names that match signage and the schedule.
3. Under **Travel**, add approved hotels, directions, and transportation notes.
4. Use **Program → Offsite** for separately managed activities that need their
   own location, time, capacity, or public visibility.
5. Compare the saved venue and room names with the public event and schedule.

For virtual or hybrid events, do not invent a physical venue merely to satisfy
a form. Set the correct format and use the virtual-session workflow described
in the [program how-to](./program-how-to.md).

## Configure tickets and registration availability

Tickets define what an attendee can select. Event-level registration controls
define whether the flow is open, while each ticket can also have its own price,
quantity, role, sale window, and special purpose.

![ConferenceOS organizer ticketing](../../public/help/images/1.0/organizer-ticketing.jpg)

_Figure 3 — Ticketing shows price, inventory, sale windows, sold counts,
checkout holds, and tier relationships for the current event._

1. Open **Audience → Tickets** or the Tickets section in Settings.
2. Set total event capacity and the registration-open state.
3. Create each ticket type with a clear name, description, price, quantity, and
   attendee role.
4. Set optional sale-start and sale-end times. A missing start means the ticket
   becomes eligible when event sales open; a missing end leaves it eligible
   until another availability rule closes it.
5. Mark scholarship, complimentary, or virtual ticket types only when that is
   their real operational purpose.
6. Save, then test `/events/<event-slug>/register` in the same payment mode the
   event will use.

**Expected result:** an eligible ticket appears only while both event and
ticket availability rules allow it and inventory remains. A paid selection
still requires a valid checkout result before registration is confirmed.

Prices, refunds, transfers, complimentary access, and live payment-provider
operations have customer or financial effects. Review the event, amount,
recipient, provider mode, and result before confirming them.

## Publish policies and attendee guidance

1. Open the Settings policy section.
2. Review Terms of Service, Privacy Policy, Refunds & Transfers, Code of
   Conduct, and Accessibility content for this event and operator.
3. Publish only owner-approved legal and policy text.
4. Add event FAQs in **Knowledge Base** and publish only answers safe for the
   attendee-facing agent and public experience.
5. Configure **Convince Your Boss** content when the event offers that public
   planning aid.
6. Test `/events/<event-slug>/policies` and each linked policy signed out.

ConferenceOS supplies a publishing surface, not legal advice. Do not describe
placeholder or unfinished policy controls as complete.

The built-in privacy and cookie templates describe consent-gated first-party
tracking. Published organization overrides take precedence over these templates;
review and republish any override that still describes local-storage-only
consent, pre-consent tracking, or anonymous-only analytics.

## Add tracking, domains, embeds, and integrations safely

- **Tracking & Pixels** stores approved measurement identifiers and custom
  snippets. Use only identifiers authorized for this event and consent model.
- **Custom domain** records the event hostname. DNS and provider verification
  are separate operator actions.
- **Embeds** create controlled schedule or event snippets. Test the allowed
  origin and public output before distribution.
- **Integrations** expose configuration status and event-level controls. A
  visible control does not mean its server credential exists.

Never paste secret values into public copy, documentation, screenshots, or
fields that are not explicitly secret-management controls.

## Run the signed-out publishing check

Before announcing the event:

1. Confirm event name, slug, dates, timezone, format, venue, rooms, and contact.
2. Review branding, public sections, header, footer, policies, travel, and FAQs.
3. Verify tickets, quantities, sale windows, payment mode, and registration
   confirmation.
4. Confirm the schedule is intentionally draft or intentionally published.
5. Open the entire public journey in a signed-out browser: event home,
   registration, confirmation, schedule, speakers, sponsors, policies, and
   accessibility information.
6. Repeat the most important journey at mobile width and with keyboard-only
   navigation.
7. Record and assign any warning; do not dismiss it merely to make a checklist
   appear complete.

## Troubleshoot setup and publishing

- **The public page says coming soon:** verify event lifecycle status and the
  visibility of the relevant section.
- **A ticket does not appear:** check event sales state, ticket sale window,
  quantity, holds, role, and whether an external ticket URL replaces checkout.
- **A schedule is hidden:** confirm the schedule publish state and that the
  session itself is public.
- **Branding did not change:** confirm the save result, refresh signed out, and
  distinguish organization defaults from event overrides.
- **A custom domain does not resolve:** verify the saved hostname, DNS, provider
  assignment, and certificate state; a saved field alone cannot complete DNS.
- **A setting is missing:** confirm the account's event permission and whether
  the feature is applicable to this event type or enabled installation.

Private events are excluded from site-wide speaker directories, homepage event
and sponsor lists, speaker previews, testimonials, and demo discovery. Selecting
a private event as the homepage feature does not publish it there, on About, or
in the shared featured-event navigation. Private events cannot be opened as
anonymous demo previews. Public quote
cards require a published quote and session; selected quotes are not public
previews. Draft recap summaries are withheld from attendee page data.

Site-wide discovery requires both public visibility (including legacy blank
visibility) and a Published or Completed status. Draft, Coming Soon, Cancelled,
and private events do not contribute event details, speakers, testimonials,
sponsor logos, or featured-event content. Sponsors with no eligible event are
also omitted. Site-wide legal pages use the featured event's refund date only
when that event meets the same rule; otherwise they use the generic deadline.
The organizer's quote-card preview and download controls appear only after both
the quote and its session are published. Password-protected cards require an
unlocked browser; an unlocked request forwards only that event's access cookie.
