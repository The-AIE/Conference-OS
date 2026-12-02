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

General event pages, downloads, APIs and share images require a published/completed public event, a valid event unlock cookie on a published/completed event, or event staff access. Shipped static assets remain public.

Draft events and private events without passwords have no anonymous access page. Without staff or capability access, unmapped custom domains and domains bound to unpublished or private-without-password events return the same empty, non-cacheable 404. Published password prompts show only “Private event”, password instructions, an “Access password” field and “Continue”; no event branding, social links, content, custom markup or trackers appear.

Issued capabilities authorize only their named resource, independently of event publication; they do not unlock neighboring pages or add the general event shell, custom head markup, or trackers. Ordinary public group registration without an order token keeps the complete event shell. Leaving a minimal capability or unlock shell reloads the document so subsequent schedule navigation has the theme, footer, consent controls, toasts and error boundary. Checks differ by capability. In particular, shared-report and group-order management links do **not** expire. The table describes bearer access; signed-in owner/staff paths have separate authorization.

| Capability | Token type | Checks actually performed (source file:line) | What it shows |
| --- | --- | --- | --- |
| Invitation claim | 32 random bytes, base64url; stored SHA-256 hash | Shape and hash lookup in `src/app/(public)/events/[eventSlug]/invite/[claimToken]/page.tsx:51`; event match, suppression, prior registration, and expiry **when set** in `src/lib/invite-lists.ts:319`. | Invitation, pass choices, registration questions. |
| Sponsor comp claim | 32 random bytes, base64url; stored SHA-256 hash | Shape/hash lookup in `src/lib/services/sponsorship-read.ts:316`; event match, ALLOCATED/SENT state, and expiry **when set** in `src/lib/sponsor-comp-tickets.ts:160`, called by `src/app/(public)/events/[eventSlug]/sponsor-claim/[claimToken]/page.tsx:56`. | Comp claim, sponsor name, pass and questions. |
| Reviewer invitation | HMAC-signed invitation | Signature, shape and TTL in `src/lib/cfp-reviewer-invite.ts:112`; event/reviewer match and stored invitation ID, expiry, revocation and use checks in `src/app/(public)/events/[eventSlug]/reviewer-invite/[token]/page.tsx:44` and `:127`. The page has an already-accepted view; the request gate rejects used invitations (`src/lib/public-event-access.ts:171`). | Reviewer invitation acceptance. |
| Reviewer queue | HMAC-signed session cookie | Signature/TTL in `src/lib/cfp-reviewer-invite.ts:179`; event binding and reviewer not REMOVED in `src/lib/cfp-reviewer-access.ts:136`. | Event name and review queue. |
| Group-seat invitation | Prisma `cuid()` default (`prisma/schema.prisma:818`); creation supplies no token override (`src/app/(public)/events/[eventSlug]/register/group/actions.ts:367`) | Token lookup/event match in `src/app/(public)/events/[eventSlug]/register/group/claim/[claimToken]/page.tsx:40`; unused, unrevoked, unexpired `claimExpiresAt`, GROUP_RESERVED registration, ACTIVE order and PAID payment in `src/lib/registrations/group-seat-claim-state.ts:17`. | Seat claim, pass and registration questions. |
| Group-order management | 32 random bytes, hex, issued by `generateAccessToken()` | Matching `accessToken` and event ID in `src/app/(public)/events/[eventSlug]/register/group/page.tsx:119`. **No management-link expiry, revocation or order-state admission check.** `claimExpiresAt` limits seat claims, not this page. | Event name/date, order/payment state, purchaser email, seats and claim links. |
| Media resources/download | UUID bearer token | Token shape/lookup, event match, APPROVED and not revoked (`src/lib/media-resources-server.ts:20`, `src/lib/media-resources.ts:85`). No expiry check. | Press kit and its downloadable resources. |
| Directory connect | 32 random bytes, base64url | Shape, active token, event binding and active owner registration (`src/lib/directory-connect.ts:227`); directory feature and viewer eligibility in `src/app/(public)/events/[eventSlug]/connect/[token]/page.tsx:55`. No token expiry check. | Event name and connect flow; eligible registered viewers get a privacy-filtered card. |
| Embedded schedule | 24 random bytes, base64url | Token lookup, SCHEDULE kind, enabled flag, allowed origin/referrer host **or** IP CIDR, and schedule not DRAFT in `src/app/(embed)/embed/[token]/schedule/page.tsx:26` and `:49`. No token expiry check. | Generic title until authorized; then event title and published sessions within the event window. |
| Shared report | Organizer action issues 32 random bytes, hex (`src/app/(admin)/organizer/events/[slug]/reports/actions.ts:201`); schema default is `cuid()` | Token lookup only in `src/app/(public)/reports/[token]/page.tsx:21`; the request gate compares the resolved event slug (`src/lib/public-event-access.ts:189`). **No expiry or revocation check; no `expiresAt` field.** | Event name, stored report data, promoter name/email and print control. |
| Ticket confirmation | Event-bound HMAC proof | Signature/expiry/event in `src/lib/confirmation-token.ts:125`; registration event and transfer generation in `src/app/(public)/events/[eventSlug]/confirmation/page.tsx:175`; PENDING shows processing, only CONFIRMED shows ticket details. | Ticket-holder confirmation; contact/transfer controls perform separate owner/capability authorization. |
| Phone verification/resend | Confirmation HMAC proof (or authenticated owner); phone verification also needs the SMS code | Event/registration ownership and current transfer generation (`src/app/(public)/events/[eventSlug]/verify/actions.ts:47`), rate limits, SMS consent and code hash/expiry (`src/lib/registration-verify-server.ts:285`); resend checks configuration, consent and issuance limits (`src/app/(public)/events/[eventSlug]/verify/actions.ts:178`). | Contact verification result or resend status. |
| Email verification | Random base64url token; stored SHA-256 hash | GET page only loads event metadata and passes the token (`src/app/(public)/events/[eventSlug]/verify/email/page.tsx:19`); request gate requires shape, event-scoped hash and future expiry (`src/lib/public-event-access.ts:200`). Action applies rate/BotID checks (`src/app/(public)/events/[eventSlug]/verify/actions.ts:102`) and token verification (`src/lib/registration-verify-server.ts:216`). | Verification outcome and confirmation link on success. |
| Ticket transfer | 32 random bytes, base64url; stored SHA-256 hash | Shape/hash lookup, event match and expiry in `src/app/(public)/events/[eventSlug]/register/transfer/[token]/page.tsx:42` and `:128`; enabled transfers, deadline, CONFIRMED and not checked in (`src/lib/ticket-transfer.ts:82`). | Transfer form or unavailable state. |
| Completed transfer receipt | Original transfer token, hashed for audit lookup | Matching REGISTRATION_TRANSFERRED audit record and event-bound registration (`src/app/(public)/events/[eventSlug]/register/transfer/[token]/page.tsx:73`). No receipt-expiry check. | Already-transferred receipt; cannot repeat the transfer. |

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
