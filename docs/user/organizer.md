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

### Attendee organization logos

In event settings, add or edit organizations shown beneath the public event hero.
Upload a PNG, JPG, or WebP, paste an allowed HTTPS image URL, or use an existing
static image path starting with one `/`, including `/org-marks/<filename>.svg`.
Paths must end in lowercase `.jpg`, `.jpeg`, `.webp`, `.png`, `.gif`, `.svg`, or
`.ico`. Application/API routes, encoded path characters, backslashes, whitespace,
control characters, and directory traversal are rejected. Upload MIME and size limits still apply; SVG uploads are not accepted.

New or changed URLs must use public, credential-free HTTPS hosts allowed by the
site’s image policy. Logos copied from this install or the current public serving
origin become portable paths when the effective origin and port match. A stored
custom domain alone does not qualify. Nonportable URLs, including mapped event
routes and uppercase or mixed-case extensions, remain absolute only if the image
policy allows them on the install, current serving origin, and stored event
custom domain. Otherwise they are rejected. Nonportable site paths are rejected.
Other external `/org-marks/` URLs must pass the image policy and remain absolute.
The saved site path can be edited (including its query string) or reused in Add.
After saving, the row shows the normalized values and Save becomes disabled
until another edit. Other allowed external URLs stay absolute, including URLs
whose path starts with two slashes. Portable paths cannot start with two slashes.
A rejected URL keeps your draft, removes its preview, and shows its validation
message beside the logo field. Re-pasting the same URL or changing only surrounding
whitespace keeps the error and preview suppressed. Enter a genuinely different
URL to clear the error and save again.
Name errors appear beside the name. Unexpected save failures show a safe retry
message and keep your draft. Clear the field to remove a logo. Saving unrelated fields
preserves an unchanged legacy URL, but does not repair it or guarantee it loads.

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
- Review proposals in the event CFP workspace. In the blind review queue,
  **Speaker edited** shows the most recent speaker edit in the event time zone.
  **Edited after your score** means the proposal changed after your first score.
  Check the revised text before making a decision. The flag reflects only
  your own score and stays visible if you rescore. An active recusal hides it.
  If the event time zone is unsupported, the timestamp uses UTC. If you see
  **Edit history unavailable**, refresh before relying on the edit history.
  You can still review the proposal.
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
- Before Stripe invoicing begins, unpaid invoice and group orders hold seats for up to **60 minutes**, including older orders with longer stored deadlines. Invoice payment terms remain 30 days and do not extend the hold. After expiry, recording invoice payment must recheck available capacity; paid and unclaimed group seats remain reserved. A new reservation releases stale holds in its serializable transaction, and an Inngest sweep cancels expired pending invoice and group registrations every five minutes when Inngest is running. Expired single-card holds remain pending for late payment capacity and discount checks; explicit cancellations remain terminal. Live capacity queries exclude expired holds even if the sweep is delayed; cached public remaining counts can lag by up to 60 seconds.

Once a Stripe invoice ID is bound to the order, its seats stay held until payment or provider cancellation. A failure before binding keeps the original 60-minute hold and allows local payment or cancellation. A failure during finalization or sending keeps the bound hold for retry or cancellation. Cancelling bound seats first deletes a draft or voids an open or uncollectible invoice; if it is paid, refund the payment instead. Marking an invoice uncollectible keeps its seats held; organizer cancellation must still delete the draft or confirm that Stripe has voided the invoice.

The reservation foundation is default-off. Only `STRIPE_INVOICE_DUE_DATE_HOLDS=true` enables finite invoice reservation reads; other values retain the existing behavior. This foundation does not issue finite invoices or add provider, invoice settlement, or refund machinery. With the flag enabled, an outstanding Stripe-bound order stored with payment method `STRIPE` and a finite seat expiry counts until that exact instant. Legacy `INVOICE` orders, null expiries on outstanding Stripe-bound orders, and sentinel holds retain their protection. Ordinary unpaid holds retain their 60-minute ceiling, and legacy rows without an expiry retain 45 minutes. Checkout, discount counts, inventory queries, and deferred sponsor grants read the owning order; individual invoice-owned seats still refuse card checkout and matching stale card captures follow the existing refund path.

A draft with a mismatched total or currency is rejected before binding. A mismatched finalized or open invoice is left open without being sent.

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

Open **Entitlements** in that workspace to set ticket quantities and attendee-report access for an event-owned tier, an add-on, or a sponsorship exception. A blank quantity omits that ticket type. Zero is an explicit limit of zero. An exception requires a business reason and records the acting organizer as approver. Saving a source does not turn the rules on, and this screen cannot activate ticket or attendee-report entitlements. If either category is already active, source saves are refused. Leave those categories inactive until package policy is decided. A saved source blocks deleting its tier, add-on, or sponsorship. Remove the source on this screen first; the audit keeps the original approval, allowances, retiring organizer, and reason. If another organizer changes the same source, reload this screen before saving or removing it. This screen does not yet warn when a reduction falls below issued passes. Community-partner removal still needs that source removed first; it does not retire the exception on its own.

To grant physical booth access for a specific purchase, open **Sponsors** in
the event sponsorship workspace, expand the sponsor, and check **Booth access**
beside that purchase under **Add-ons**. Removing and re-adding a purchase
requires a fresh grant. A level that includes booths or a booth explicitly
listing the sponsor’s level also grants access. An empty level list leaves
the booth unrestricted but grants no access on its own. Size and level
restrictions still apply. Changing eligibility leaves assignments intact.
Before rollout, review the [booth access impact query](../release-architecture/booth-access-impact.sql).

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
A global administrator must also open the event’s **Check-in** page and use
**Check-in staff assignments** to assign the staff member’s immutable user ID
from the identity provider. Enter the same ID and choose **Revoke** to remove
access for that event. Email addresses are not assignment identifiers.
After upgrading, existing install-wide check-in staff must be assigned per
event; otherwise they receive “Not assigned to this event”.

Check-in assignments and their actor IDs are retained as access-control audit
configuration during subject erasure and are excluded from subject export.
Revoke check-in access explicitly using the event’s assignment control.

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

On the event reviews page, status and highlight changes appear after a confirmed save. Highlight controls in the site-wide reviews workspace also reflect the confirmed value. If page refresh fails after a highlight is saved, the control keeps the saved value and shows “Highlight saved, but pages could not refresh.” Repeating the same request preserves that value. If the write fails or conflicts with another update, the page shows an error and keeps the previous local value.

The shared public feedback readers include approved session reviews only when the session and schedule are published. Completed-event pull quotes still require a reachable public speaker profile and a session within the event window. Public testimonial and pull-quote rows omit internal moderation, consent, and pagination timestamps; moderation readers retain those fields.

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

Before Stripe invoicing begins, the organizer's **Mark paid** action rechecks capacity for every seat, even during an active hold, and rechecks released discount uses. If capacity is unavailable, it cancels all order seats; an unavailable discount also prevents settlement. The invoice stays outstanding and the action explains why. This action records payment; it does not charge or refund a bank transfer. Reconcile any money received outside ConferenceOS before retrying.

If a previously issued card Checkout Session is paid for an invoice registration, ConferenceOS requires its ID to match the stored session and requests a refund through payment reconciliation. The invoice and its seats remain unchanged. A pending or failed refund still needs reconciliation; replaying a successful refund does not refund twice. For an invoice-owned group, both the stored Checkout Session and payment identity must match, together with the group amount and currency; missing or mismatched evidence is refused without changing seats or requesting a refund.

Stripe invoice settlement divides the validated invoice total equally among its seats in whole cents, assigning any remainder one cent at a time by ascending registration ID. These amounts are stored with the shared PaymentIntent and remain unchanged on replay. Bulk refunds use each selected seat's stored amount; a seat allocated zero cents is refused without a provider refund.

When `STRIPE_INVOICE_DUE_DATE_HOLDS=true`, Stripe invoice settlement also validates the exact PaymentIntent and charge and saves capture ownership atomically with the paid invoice and seat allocations. A replay does not claim ownership of a previously paid legacy invoice. Missing charge identity or paid time cannot create ownership; captured money enters defensive refund reconciliation, with a durable manual-review record. A concurrent successful settlement prevents a stale delivery from refunding that invoice.

Amount or currency drift leaves seats unchanged and never triggers an automatic refund. The first `invoice.capture_review` audit retains validated provider identifiers, observed and expected amounts/currencies, and internal invoice, order, event, and seat identifiers. Its fixed reason and evidence remain available for manual reconciliation, including after later matching evidence settles the invoice. Rejected nonpending seats use the existing idempotent refund path; pending or failed refunds still require reconciliation. Refund retry workers and sweeps remain separate work. Unset, false, and other flag values retain the existing settlement path.

With that exact opt-in, refunds for a captured Stripe invoice are recorded from validated individual refund objects. Charge-level refund totals alone cannot confirm a refund. Distinct succeeded partial refunds accumulate in the captured currency; pending refunds do not erase a previously complete refund. Failed or canceled refunds retain a fixed reconciliation reason, and retries do not create duplicate outcomes. These immutable refund outcomes do not themselves change seats. A separate transactional claim requires an inventory proven closed through commit before it can restore an owned cancellation after an exact refund failure or cancellation. Stripe list snapshots cannot provide that guarantee, so webhook deliveries currently leave these seats cancelled for reconciliation. Refunds with missing capture ownership or invalid refund identity remain retryable and require reconciliation. Missing or malformed restoration-only evidence does not roll back a valid refund observation; it stays in manual review. Existing refund-application reviews remain available. Exact tracked refunds for rejected payments still reconcile their terminal status and activity, including a later payment on a cancelled registration and rejected group or invoice-owned Checkout payments. They do not create invoice refund outcomes or change seats. An invoice payment that should have capture evidence remains retryable when that evidence is missing. Historical non-invoice payments retain their existing refund handling.


If a sponsorship change or organizer session-signup change reports “Request conflicts with current resource state”, refresh the page and try again.

Rooms and venue booth templates are shared across events. Updating or deleting a
shared room or booth template, or archiving a booth template, requires a site
administrator. Event ownership or event-admin membership alone does not grant
these permissions. Demo access remains read-only.

Required venue and room names and address fields are trimmed,
capacities must be positive integers or unset,
and soft capacity cannot exceed a set hard capacity. Changed rows and their
audit entries commit together; unchanged retries do not create audit entries.
Unchanged legacy text can be resubmitted without shortening it; newly edited text
must fit the field limits. A room capacity edit preserves an unchanged legacy name
or notes, even when that text exceeds the current length limit.
Blank optional text saves as unset, and blank or omitted
organizer country defaults to USA. Agent updates preserve omitted fields.
Organizer venue controls retain Wi-Fi editing, with Wi-Fi and emergency contact
values excluded from audit diffs. Existing equipment arrays and objects survive
unrelated room edits. Legacy scalar equipment is preserved until a checkbox is
changed, which replaces it with the selected equipment flags.

With the same default-off opt-in, a failed or cancelled refund webhook records the exact refund observation and a durable `restoration_evidence` manual-review item only when matching cancelled inventory and an exact outcome identity exist. The immutable observation commits before review-only reads; malformed optional evidence cannot undo it. Seats stay unchanged. The review identifies the capture, exact refund outcome, amount, status, revision, affected registrations, cancellation history, recorded sibling states, and canonical and audited dispute vetoes. Replays check the terminal outcome review before rereading seats or history. Stripe list snapshots cannot prove that an undelivered sibling refund will not appear; no approved provider-closure protocol exists, and a local database lock does not establish provider closure.

A cancelled seat whose audited predecessor was `CHECKED_IN` is always manual-only, even if a closure protocol is approved later. The closed-inventory proof exists only in a Vitest-only helper outside production code; its fixtures control the complete refund source through commit. Its `restoration_capacity` result is test-only. It checks capture-owned cancellation history, prior exact succeeded coverage, current refund totals, dispute vetoes, event and ticket capacity, group revocation and cancellation ownership, and discount expiry and usage. Organizer cancellation supersedes refund ownership even when the group order remains PAID.

Each blocked outcome has its own permanent manual disposition. Replay and later free capacity cannot restore it. A separately authorized successful resolution on a new eligible outcome can close earlier reviews while retaining their evidence and recording the resolving outcome. No such resolution is exposed through today's webhook. Committed transitions publish ticket-count invalidation once; if publication fails, the committed result stands and the cache's normal 60-second expiry remains the fallback. This does not add automatic cancellation on succeeded refunds or enable the feature flag.

Legacy non-invoice registration restoration remains independent of group-order reactivation. It restores the registration and clears only its own seat revocation. Reactivating a cancelled group requires a paid order and audited refund cancellation ownership; later organizer cancellation takes precedence. Ambiguous ownership leaves the group cancelled and records a durable `registration.restoration_review`. Benign group edits do not invalidate audited ownership. An open dispute freezes the seat without cancelling the active group or recording refund cancellation provenance.

With `STRIPE_INVOICE_DUE_DATE_HOLDS=true`, invoice dispute deliveries save exact capture-owned `invoice.dispute_opened` and `invoice.dispute_closed` history even when seats are already frozen or cancelled. A lost close cancels eligible seats even if the open delivery was missed. A won close while another recorded dispute remains open saves history and keeps seats frozen without creating that close's manual-review row. Once all recorded disputes are won, a close with blocked seats creates a bounded manual-review item: clean provider snapshots and absent local refund rows cannot prove every funding capture refund-safe through commit. No approved closure authority exists, so dispute webhooks never restore seats. Appeals freeze access unless local state is already won. Local won is terminal: later reopening observations, including appeals and prevention, save history and durable manual review without changing canonical state or refreezing seats. Prevention otherwise freezes access and records manual review. History actions follow the delivered event type while canonical provider status determines state and seat effects. Cancelled seats, checked-in predecessors, and ambiguous ownership remain manual-only. Refund evidence keeps access blocked for reconciliation even after a failed refund; no automatic refund-inventory restoration or retry worker is enabled. Check-in, transfer, workshop access, and group claims remain unavailable while the seat is frozen or cancelled.

Unless the local dispute is already won, a later lost close with the stored dispute amount and currency cancels eligible seats; the group order is cancelled once all its seats are cancelled. A later amount or currency mismatch is an observation for manual review, never authority to refund or change the canonical dispute state. The delivery history retains the observed values; one linked `dispute_amount_drift` or `dispute_currency_drift` review retains the previous canonical state and leaves seats and orders unchanged. Replaying that delivery adds no history, review, or access effects. An initial dispute currency mismatch remains rejected.

Capture-owned dispute observations also retain history and a linked `dispute_seat_effects_blocked` manual-review item when registrations are missing, exceed the 500-seat bound, have mismatched payment identities, or the invoice or order is no longer paid. Those deliveries acknowledge replay without changing seats or order state. Ownership still requires valid durable capture and invoice funding evidence. Unknown ownership records one immutable manual-review item per dispute, attributed to `StripeDispute` with validated canonical dispute and available charge and PaymentIntent identifiers. Missing identifiers remain null; it does not assign invoice ownership. Later deliveries re-evaluate current exact capture evidence while preserving the original review. Capture settlement does not replay unknown disputes; automatic reconsideration requires an owner-approved retry or reconciliation boundary.
Dispute results count newly created durable audit rows: delivery history, a new canonical state, registration or group evidence, and reviews. Updating an existing canonical state adds no row; exact committed replay returns zero before mutable funding checks. An actual group cancellation has exactly one attributable audit even when all its seats were already cancelled. Only the delivered dispute’s new validated loss can cancel seats or groups; another dispute’s historical loss cannot authorize those effects. Failure diagnostics use only the bounded categories `provider_shape`, `ownership_evidence`, `transaction_conflict`, and `unexpected`, without raw errors or provider identifiers.

When the flag is enabled, receipt-less legacy registrations still use the legacy dispute handler. A won or warning-closed dispute can restore those registrations only with a validated, paid, fully captured Charge in the dispute currency, with zero refunded amount and a false refunded flag. Missing, malformed, unpaid, or incompletely captured funding produces a retryable failure without changing registration or group state or writing a success audit. Valid refunded funding or a currency mismatch records one immutable `restoration_evidence` manual-review item per dispute and acknowledges without restoring seats. A later explicit delivery re-evaluates funding while preserving that first observation. Existing transition-history and group restoration checks still apply. Every supplied non-null Charge invoice must be valid and agree with known legacy orders before routing or acknowledgement; an unknown-ownership invoice claim must resolve locally and must not conflict with a known group payment order. Null or missing invoices retain the legacy path. Exact committed replay also checks any supplied invoice against the original delivery invoice. A missing or null PaymentIntent on either object uses the other validated identity; supplied non-null identities must agree.

The owner may enable or roll back the invoice due-date dark flag only when every webhook worker runs the same build. Enabling remains an owner step after Stripe test-mode verification. Capture settlement, refund application, and disputes share the transaction advisory lock on the Stripe invoice ID (namespace 665), with local ownership revalidation and Serializable retries.
