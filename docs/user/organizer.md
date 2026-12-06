# Organizer guide

ConferenceOS gives organizers one event-scoped workspace for event setup,
tickets, the call for proposals, schedules, registrations, CRM, messaging,
sponsorship, onsite operations, and reports. Protected pages require Clerk and
an authorized site admin or event member; the exact tabs and actions depend on
that principal's permissions.

![ConferenceOS organizer event overview](../../public/help/images/1.0/organizer-event-overview.jpg)

_Figure 1 — The event overview combines a live readiness checklist with
registration, attendance, program, and budget signals._

For step-by-step procedures, expected results, limits, and troubleshooting,
use the complete feature chapters:

- [Event setup and publishing](./event-setup-how-to.md)
- [Program, CFP, and content](./program-how-to.md)
- [Audience, registration, and event day](./audience-operations-how-to.md)
- [CRM, sponsors, partners, vendors, and support](./crm-partners-support-how-to.md)
- [Outreach, promotions, analytics, and reporting](./outreach-reporting-how-to.md)
- [Operations, projects, integrations, and administration](./operations-admin-how-to.md)

## Understand the workspace

Select an event from `/organizer/events`. The left navigation groups tools by
**Program**, **Audience**, **Partners**, **Finance**, **Outreach**, and
**Operations**. The event name above the navigation is the scope boundary;
verify it before every import, export, message, or bulk change.

The readiness checklist is derived from current event data. Complete every
required item before launch, but investigate warnings instead of treating them
as automatic blockers or completed work.

## Start an event

1. Open `/organizer/events` and choose **Create Event**.
2. Enter the event name, slug, dates, timezone, and format.
3. Open the event workspace and complete **Settings** before sharing public links.
4. Configure ticket types under **Tickets** if the event accepts registrations.

Public event routes use `/events/<event-slug>`. Always test that URL in a signed-out browser before announcing it.

## Settings, branding, and policies

Use **Settings** to configure event identity, dates, timezone, format, venue,
capacity, public navigation, lifecycle state, and the knowledge base available
to attendee-facing help. Configure organization and event branding through the
provided controls; do not place secrets in public copy or branding fields.

Publish the event's Terms of Service, Privacy Policy, Refunds & Transfers,
Code of Conduct, and Accessibility information before sending people to a live
registration flow. Policy and legal content remain the operator's
responsibility.

## Public navigation

Open `/organizer/events/<event-slug>/navigation` to rename, reorder, group,
hide, or add links in an event's header and footer. The header uses the same
configured links on desktop and mobile. On sites with a parent-site bar, the
featured event's navigation also appears on site-level pages.

The default event menu contains Participate, Schedule, Speakers, Sponsors,
Partners, and Event Info. Past events and Past speakers are not added
automatically. To add these in the event editor, use full HTTPS URLs with
**External** enabled: `https://<event-site>/speakers` for the speaker archive,
or a group linking to `https://<event-site>/events/<past-event-slug>`. Internal
event links are restricted to the current event. Removing a menu link does
not remove its page.

With no saved rows, the editor previews the built-in defaults. The first edit
saves the whole list. Hiding every item keeps the menu empty; deleting every
saved row restores the defaults. Event identity, search, Help, account controls,
and the separately managed registration action are outside this link list.

## Build and publish the program

- Configure the CFP before sending speakers to `/events/<event-slug>/cfp`.
- Review proposals in the event CFP workspace.
- **External CFP reviewers:** under the event CFP page → **Reviewers**, invite
  by email (optional name). When Resend is configured, ConferenceOS sends a
  signed magic-link invite. The invitee opens the link to score that event's
  submissions without needing a full account first (scoped session). Re-invite
  regenerates the token and re-sends; **Remove** revokes access and invalidates
  outstanding tokens. Reviewers can score only — accept/decline stays
  organizer-only. Without Resend, the assignment is still saved (configure email
  for delivery).
- Reviewer score aggregates on the CFP detail panel exclude anyone who self-recused for a conflict of interest. The same panel lists active COI recusals (reviewer id + optional reason) so you can reassign or clear a mistaken recusal. Clearing a recusal is organizer-only and should include a short audit note when useful.
- Build the schedule under **Schedule**, assigning sessions to rooms and times.
- Keep the schedule in draft while it is incomplete. Public schedule pages show a coming-soon state until the schedule is published. That state links to the save-the-date signup while the event is `COMING_SOON` or `PUBLISHED`.
- Check the public schedule and speaker pages after publication.

![ConferenceOS organizer schedule](../../public/help/images/1.0/organizer-schedule.jpg)

_Figure 2 — The schedule workspace shows publish state, automated checks, and
the board/list tools used to place sessions._

## Activity feed

Open **Activity** in the event workspace for a reverse-chronological feed of operational updates: registrations, webinar imports, media, sponsors, speakers (including asset/slides uploads), and CFP decisions. Use the category chips to hide streams you do not need; your hide preferences are stored for you as the signed-in organizer. Each row links to the related organizer record when one exists. The feed is paginated and reads existing DomainEvent rows (instrumentation is the separate unified write path).

## CRM, support, and relationship work

Open **Audience → CRM** for the event-scoped people, organizations, and pipeline
views. Records can reflect registrations, speakers, sponsors, vendors,
volunteers, and imported prospects. Search before creating or importing to
avoid collisions.

![ConferenceOS organizer CRM people view](../../public/help/images/1.0/organizer-crm.jpg)

_Figure 3 — The CRM people view makes event scope, role history, search, and
collision review visible before relationship work begins._

Subject detail pages compose notes, tasks, tags, timeline, pipeline, support,
enrichment, and role-specific context. Add only information needed for event
operations. Use support cases for inbound help work and CRM tasks for follow-up;
do not turn private correspondence into public event content.

Support mailbox and sponsor-routing features depend on the operator's email
provider and Workspace configuration. Verify the recipient event and queue
before transferring a case. An unknown sponsor sender must not silently create
an EventSponsor relationship.

## Registration and event day

- Registrations are managed inside the event workspace. Capacity and ticket availability must be checked before changing inventory.
- Ticket sale windows are optional. A missing start makes a ticket available as soon as event sales are open; a missing end leaves it available until another availability rule closes it. For standalone tickets, the server checks both dates when reserving a single ticket, group order, or invoice order, including requests from an older page. The start and end instants are inclusive. Administrative registrations, comp grants, scholarship approvals, and transfers do not gain a public sale-window restriction.
- Closing a ticket sale window does not shorten an existing checkout session. A single-ticket reservation created inside the window can still open Stripe checkout after sales end if its original checkout expiry is at least 30 minutes away. A new group checkout requires at least 32 minutes remaining; an already-open session remains usable until its checkout expiry. Expired holds cannot start checkout.
- Unpaid invoice and group orders hold seats for up to **60 minutes**, including older orders with longer stored deadlines. Invoice payment terms remain 30 days and do not extend the hold, except for an invoice sent with **Send via Stripe**: its seats stay held until 7 days after the Stripe due date. After expiry, recording invoice payment must recheck available capacity; paid and unclaimed group seats remain reserved. A new reservation releases stale holds in its serializable transaction, and an Inngest sweep cancels expired pending invoice and group registrations every five minutes when Inngest is running. Expired single-card holds remain pending for late payment capacity and discount checks; explicit cancellations remain terminal. Live capacity queries exclude expired holds even if the sweep is delayed; cached public remaining counts can lag by up to 60 seconds.
- Stripe checkout is available only when valid Stripe configuration is present. Do not advertise live payments on an installation that still uses test or placeholder keys.
- Use **Check-in** for attendee lookup and QR scanning. The checked-in state is the attendance record used by attendance-dependent features.
- Use reports and exports only for the event you are operating, and handle attendee data according to your privacy and retention policy.

![ConferenceOS organizer ticketing](../../public/help/images/1.0/organizer-ticketing.jpg)

_Figure 4 — Ticketing exposes price, inventory, sales windows, sold counts,
checkout holds, and tier relationships in one event-scoped view._

Discount codes, complimentary tickets, refunds, transfers, inventory changes,
and payment-provider operations have financial or customer effects. Review the
event, amount, recipient, and resulting state before confirming them.

The claim page distinguishes revoked invitations, cancelled seats or orders,
open payment disputes, and orders awaiting payment. It does not offer the claim
form for an unavailable seat. A disputed seat remains frozen; a won dispute can
restore it, so check its status before arranging another ticket. Purchaser
**Restore** only clears a link revocation for a reserved seat on an active,
paid order. It cannot clear a refund or dispute revocation; the matching payment
reversal must restore that seat.

Unclaimed group seats can be claimed only while their registrations remain reserved.
A full seat refund, an open payment dispute, or an organizer cancellation revokes
that seat's unclaimed link. Cancelling every registration closes the group order;
a partial group refund leaves unaffected seats available. A won dispute or failed
refund can restore the affected registration and the link revoked by that payment
transition. It does not clear an earlier or replacement manual link revocation,
and a later organizer cancellation takes precedence. Claimed seats retain their
claimant when a payment transition is reversed.

## Messaging and integrations

Email, SMS, AI, ESP, Slack, and webinar integrations are optional. Their controls may appear while the corresponding environment variables are unset; an unset integration must degrade safely instead of being presented as active.

Use **Messaging** for broadcasts and templates, **Support** for operational
inbound work, and **Promotions** for asset packages and UTM-tagged landing
links. Promotion asset generation does not create or spend an ad campaign; see
the [promoter guide](./promoter.md). Test any external-send workflow with an
approved recipient and verify provider delivery evidence before a live send.

## Virtual sessions (link-only)

Virtual sessions are a **link plus an import**, not an in-app player. Under **Virtual** for an event:

1. Keep **Link-only mode** on (the 1.0 default). The public page
   `/events/<event-slug>/virtual/<session-id>` shows one clear Register / Join
   button to your provider — no embedded player, no in-app registration form,
   and no attendance widgets for attendees.
2. Create the webinar in WebinarJam, Beehiiv, Zoom, or another provider.
3. Paste the **registration URL** (primary public CTA) and optional **join URL**.
4. After the session ends, set the **recording URL** so the public CTA becomes
   “Watch recording.” Closed or past events follow the same ended-state rules
   as the rest of the public site (no “registration open” treatment).

Turn link-only off only if you need the legacy in-app registration surface.
Attendance metrics can still sync for organizers when a provider supports them;
they are not shown on the public link-only page.

## Sponsorship

Use the event sponsorship workspace to manage sponsor tiers, organizations, public assets, offers, and virtual-booth information. Review every public logo, link, description, and benefit before publishing it. Sponsor access is organizer-provisioned, and private contracts or internal notes must not be exposed on public sponsor pages.

Provision sponsor access only for the intended organization and event. Check
payment state, level, benefit inventory, pass allotment, physical booth, and
public virtual-booth content separately. Consent governs attendee-list access;
a sponsorship does not create blanket marketing permission.

## Volunteers and check-in staff

The Volunteers screen has three sections: Published needs, Interest roster,
and Program settings.

Published needs are shift signups. Give each need a capacity, time, and
location before you publish it. Those signups are separate from general
interest. Review them before event day.

Program settings control the general interest form. You can leave it off,
save an empty interest list, or open applications with no published needs.
Set the deadline in the event timezone. The public page shows only benefits
you enable, with the conditions you wrote. Applying does not assign a role
or issue a pass. Fulfill a benefit yourself from the profile. A pass, when
you offer one, is issued by an organizer, not by the form or by granting
the benefit.

Interest ids are created once. Change the label freely. Disable a row that
someone has already used instead of deleting it. Load suggestions only when
you want them, and only into fields that are still empty.

Waiver collection stays off until you save wording, attest that you are
authorized to approve that supplied wording, and select the approved version
as current. The attestation records that approval. It is not a legal
conclusion. Saving a later draft does not change the approved current text.
Acceptance rows on a profile are read-only. The roster's acceptance records
are authoritative: submitting the public form again with the same email does
not attach a later waiver and does not let the person edit the profile.

The interest roster can be filtered and exported. The export is the file the
server builds for the current filters. It omits internal notes and waiver
text. A result over 10,000 rows is refused rather than cut short. Disabling
the program keeps the roster, profiles, and export. It does not delete
acceptance history. A saved program also blocks deleting the event. Do not
delete profiles or waiver evidence to remove an event.

Give onsite staff the narrow `checkin` role when they need only `/checkin`.
Test QR scanning and manual lookup, document exception handling, and keep an
organizer available for payment, inventory, transfer, badge, and identity
questions. See the [staff guide](./staff.md) and
[volunteer guide](./volunteer.md).

## Shared reports

A tokenized report link grants access to the report without an organizer sign-in. Treat the URL like a bearer credential: share it only with the intended recipient, do not place it in public channels, and revoke or replace the link if it is exposed. The report remains scoped to the event that created it.

## Before publishing

- Verify the event slug, timezone, dates, venue, ticket inventory, policies, and schedule state.
- Test a registration with the same payment mode you intend to use.
- Test protected organizer access and signed-out public access separately.
- Confirm that the deployment uses the intended database and not a shared production database.

## Before opening doors

- Confirm the correct event, local timezone, venue, rooms, and published
  schedule.
- Reconcile ticket inventory, pending payments, transfers, complimentary
  registrations, and badge data.
- Test the check-in desk with an approved test record and document escalation.
- Confirm the onsite, virtual, volunteer, speaker, sponsor, accessibility, and
  incident contacts.
- Verify that broadcast drafts, report links, sponsor lists, and exports are
  scoped to this event.

## After the event

- Reconcile attendance and unresolved support work.
- Complete sponsor benefits and consent-governed lead handling.
- Publish only approved recordings, slides, reviews, and recap material.
- Revoke temporary accounts, report links, invitations, API keys, and agent
  access that are no longer required.
- Apply the operator's retention, deletion, refund, and financial-reconciliation
  policies.

## Agents and the organizer skills library

You can operate much of the event from an MCP-capable agent (Claude Code,
Cursor, and similar) using the **organizer skills library** — workflow-shaped
`SKILL.md` files under `plugins/conference-os-admin/`. That library is separate
from in-app **promotion playbooks** (paid-ad asset packs).

- Turn on human MCP access in the MCP column of **Site Admin → Users & roles**
  (`/organizer/admin/users`), or use an event-scoped API key with the
  `mcp` scope. Never paste keys into chat.
- Lifecycle workflows: CFP decisions (`cos-run-cfp`), schedule build
  (`cos-run-schedule`), launch checklist (`cos-run-launch`). Batch writes
  dry-run and require your explicit confirm.
- Capability is whatever `tools/list` returns for your principal — see
  [using-agents.md](./using-agents.md) and [MCP-RBAC.md](../MCP-RBAC.md).


### Payment after a seat hold expires

A captured group card payment is settled as a whole order. If all seats and any discount uses are still available, the order is reinstated. Otherwise the order is cancelled and a full refund is requested. A cancelled order does not mean that the refund has succeeded: the organizer activity records whether it succeeded, is pending, or failed and needs manual reconciliation. Contact the organizer before paying again. Duplicate payment deliveries do not create duplicate refunds.

Opening a new group card checkout requires at least 32 minutes left on the hold (Stripe requires 30 minutes, plus a transport margin). An existing open checkout can be reopened until the hold expires; refusing a new checkout does not release a valid hold.

For invoices, the organizer's **Mark paid** action rechecks capacity for every seat, even during an active hold, and rechecks released discount uses. If capacity is unavailable, it cancels all order seats; an unavailable discount also prevents settlement. The invoice stays outstanding and the action explains why. This action records payment; it does not charge or refund a bank transfer. Reconcile any money received outside ConferenceOS before retrying.

**Send via Stripe** first checks that every invoice seat is still available, then holds the seats before Stripe emails the customer. If a seat was resold, nothing is sent and the action explains why. After sending, the local invoice due date matches the Stripe due date (30 days from sending), and the seats stay held until 7 days after it. If Stripe cannot send the invoice, the hold is released. When the customer pays the Stripe invoice, ConferenceOS confirms the order automatically and stores the Stripe payment, so a later Stripe refund or dispute updates the tickets. If the seats are no longer available when payment arrives, the order is cancelled, the local invoice is voided, and a full refund is requested; the organizer activity records whether the refund succeeded, is pending, or failed. Voiding the invoice in Stripe voids it here and releases its seats. Marking it uncollectible in Stripe releases its seats but keeps it outstanding, so a later payment still confirms the order if seats remain. While a Stripe invoice can still be paid, **Mark paid** refuses to record a payment, so the customer cannot pay twice. If the customer paid outside Stripe, mark the Stripe invoice paid out of band in Stripe; ConferenceOS confirms the order when Stripe reports it paid. If Stripe already reports the invoice paid, **Mark paid** applies that Stripe payment. If Stripe never sent the invoice (it is still a draft), **Mark paid** deletes the Stripe draft and then works as for any invoice; if a send finalizes the draft first, **Mark paid** asks you to refresh. If Stripe reports a refund or dispute just as the payment settles, ConferenceOS applies it to the tickets. ConferenceOS leaves a paid invoice outstanding for manual reconciliation, without confirming tickets, when the amount paid differs from the invoice, when several payments paid it, or when the payment was refunded or disputed before Stripe reported the invoice paid (in that last case the seats are also released). If **Send via Stripe** fails after Stripe may have sent the invoice, the seats stay held; check the invoice in Stripe and void it there to release them. The Stripe webhook must subscribe to `invoice.paid`, `invoice.voided`, and `invoice.marked_uncollectible`.
