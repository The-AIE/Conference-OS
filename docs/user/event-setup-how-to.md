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

Event content requires publication/completion plus public visibility or an unlock; staff also have access. Otherwise missing/unpublished/passwordless-private events and unmapped domains return empty, non-cacheable 404s. Shipped assets stay public; password forms omit branding and trackers.

Exact capabilities retain service checks in all statuses; neighbors stay locked. Capability documents omit chrome/trackers and reload on entry/exit. Tokenless group registration retains the full shell; **View Schedule** restores it after group management. Signed-in karma links use registration IDs, never bearers; confirmation checks ownership.

**Group-order links lack expiry, revocation and order-state admission checks; seat-claim expiry is separate. Reports lack expiry/revocation checks and expiresAt.** Media-resource, directory-connect and embed tokens lack expiry checks.

Unsubscribe/webhook checks are separate. Unpublished events deny registration, volunteering, save-the-date/notify and demo pages despite unlocks. Media, media-partner and scholarship application IDs/delivery flags are not capabilities.

Rotation invalidates unlocks. Enabled password limiting allows 10 attempts/event/address/15 minutes, using shared DB buckets in production and memory locally/tests/previews. Outside development, set EVENT_ACCESS_SECRET, NEXTAUTH_SECRET or CLERK_SECRET_KEY.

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
order. Hiding a section removes that content block; it does not delete the
underlying records or unpublish its destination page.

For a conference with no saved layout, the default order is hero → sizzle reel → about → keynotes → speakers → tracks →
schedule → Explore → sponsors → reviews → tickets → travel → CFP →
scholarships → recap. Other event types keep their type-specific defaults:
Explore follows the schedule for webinars and dinners, tickets for meetups and
cohorts, and speakers for virtual and destination events.
Saved layouts keep their order and visibility. When a saved layout lacks an Explore entry, Explore is hidden until you explicitly enable it in **Public page → Explore the event (site tour)**.

Explore requires three destinations with public content or open participation. Schedule requires published, in-window sessions; Tracks requires schedule publication. Sponsor previews omit organization totals. Hiding a source section does not hide its Explore link: hide Explore to remove the tour, or unpublish the destination. Broadside uses a light tour; other templates use dark styling.

Featured speakers use a horizontal showcase outside Broadside: swipe, use a trackpad, choose previous/next, or focus the row and use arrow keys. Tab brings each link into view; pointer focus keeps it stationary until the click completes. Broadside keeps its editorial layout. At 16 entries, organization marquees use two counter-moving rows; pause stops both. Reduced motion shows a static organization list and instant showcase paging.

The organization homepage has separate defaults without saved rows: hero → sponsor marquee → sizzle reel → speakers → tracks → program days → testimonials → events directory → news → newsletter → contact → site directory. The canonical tracks, program days and testimonials loaders run concurrently, once each; empty results omit their sections. Tracks and days require a published schedule and fetch at most 16 rows each; default testimonials fetch at most 8. Saved layouts retain their order and visibility.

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
fictional partner logos and reserved example links. Its organization `marks`
map starts empty. Replace its destinations
with your event URLs when configuring a real installation.

## Manage the shared venue, room, and booth-layout library

The main seed uses fictional Example Hall; AI Space Jam uses its own
Mission Assembly Hall in Example City. The original Orbital SVG maps and
16-row booth inventory are illustrations, not real venue plans. The optional
`scripts/seed-orbital-booths.ts --event-slug=<slug>` command previews inventory
changes; `--apply` writes them after the script checks the database and venue.
For the main seed, use `--event-slug=example-conf-2027 --venue-name="Example Hall"`. Imports use separate
**CSV Comet Plaza** and **CSV Starlight Loft** layouts and preserve the main seed's
sample booths. Plaza is floor 1 (display order 0), and Loft is floor 2 (display order 1). Their layouts are named **Illustrative Comet Plaza** and **Illustrative Starlight Loft**. Legacy CSV layout names are reused and renamed only after collision checks. An older bootstrap sharing those names requires manual reconciliation. Space Jam creates its own event booth inventory during its seed.
Use venue-approved plans and inventory for a real event. The community Triangle
map's orange diamond is an illustrative **Regional hub**, offset from town markers so their click targets remain clear.

Space Jam refreshes legacy venues only with seed-stamped ownership and no operator references. A matching name, Wi-Fi network, or set of room names does not prove ownership; unreferenced lookalikes remain unchanged while the seed creates and reuses a separate fictional venue.

AI Space Jam and Orbital Summit display reserved fictional `.example.invalid` contacts and sponsor links, and accept them when saving their demo records. This exception requires demo mode, the matching event slug, and server-owned seed provenance. Ordinary events continue to reject and hide placeholder contacts. Configure real contacts before using an event for a live conference.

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

The Orbital Summit sample uses the fictional Lanternwake Orbital Habitat and original room and deck names. Demo and Orbital Summit refreshes reuse a venue only when no other event references it directly or through room sessions or tracks, and it has no booth layouts; otherwise they attach a separate fictional fixture.

Explore fills complete rows on tablet and desktop. Ticket bands and Explore describe native paid offers as on sale and native free offers with RSVP, enrollment, or registration wording. Cohort and retreat bands use their tailored availability sentence once. External ticketing says “Registration is open. View ticket options.” regardless of leftover native prices or local occupancy. Closed sales and past, completed or cancelled events hide registration in the public header, navigation, events bar, session detail, hero, ticket band and Explore. Exhausted positive local capacity (including active pending holds) also hides native registration; zero or negative capacity is unset. Unavailable native tickets hide the hero, ticket band and Explore registration actions. Native ticket bands preserve the tailored webinar, meetup, dinner, cohort and retreat details. Hero, ticket band and Explore share a resolved label and destination: available ticketing takes precedence over a saved custom label/destination pair, while a label-only override uses the ticket destination. A saved custom hero pair is a pre-sale fallback only while the event remains open and native capacity remains. Speaker previews, directory cards, and profiles use trimmed owned session snapshots before owned CFP title/company fallbacks.

Speaker previews resolve snapshot ownership and distinct identities in the database before returning at most eight people in one query. Speakerless sessions consume no preview slots. Larger rosters remain available in the speaker directory.

Default homepage previews show up to 16 tracks and 16 program days; saved layouts retain the full lists. Explore uses the same resolved ticket action for availability and rendering, including sponsor and community-partner destinations.
