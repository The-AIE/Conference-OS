# CRM, sponsors, partners, vendors, and support how-to

This chapter explains the relationship workspace behind ConferenceOS 1.0:
event-scoped CRM people and organizations, imports and collision review,
sponsorship pipeline and fulfillment, community partners, vendors, inbound
support queues, and sponsor-mail routing. Sponsor users should also read the
[sponsor guide](./sponsor.md).

![ConferenceOS organizer CRM people view](../../public/help/images/1.0/organizer-crm.jpg)

_Figure 1 — The CRM people view exposes event scope, role history, search, and
collision review before relationship work begins._

## Understand how CRM composition works

ConferenceOS does not make a second universal person record for every feature.
The event CRM composes operational subjects already associated with the event,
including registrations, speakers, sponsors, vendors, volunteers, imported
prospects, and related organizations.

Opening a subject detail can combine:

- source and role context;
- notes, tasks, and tags;
- activity timeline;
- support history;
- enrichment state;
- sponsorship pipeline, deliverables, and benefit context when applicable.

The event name remains the scope boundary. A relationship in one event must not
silently expose or modify private work from another event.

When the enrichment provider fails or times out, the panel shows “Enrichment failed. Please try
again.” Provider error details are not shown. If enrichment is disabled, it shows
“Enrichment provider not configured”; no enrichment is fetched or written.

## Find a person or organization

1. Open **Audience → CRM**.
2. Choose **People**, **Organizations**, or **Pipeline**.
3. Search by the smallest reliable identifier: email, name, organization,
   sponsor tier, source role, or tag.
4. Compare source and role history before opening or changing a record.
5. Open the subject detail and verify the event, identity, source kind, and
   linked organization.

Search before importing or creating outreach data. Similar names are not proof
of identity, and a shared email is a collision to review rather than an
automatic merge decision.

## Import CRM prospects from CSV

Imported prospects are outreach contacts; they do not become registered
attendees merely because they enter the CRM.

1. Open **CRM → Import prospects (CSV)**.
2. Prepare a minimal CSV with supported headers such as email, first name, last
   name, company, tags, and role.
3. Add a source or import tag that explains why the data belongs in this event.
4. Paste or upload the CSV and run the preview.
5. Review invalid rows, duplicates, likely collisions, and the created/linked
   counts before applying.
6. Apply once, then read back the final created, linked, skipped, and collision
   results.
7. Open a sample of imported records to confirm source, organization, and tags.

Do not import a purchased list or personal data without an approved purpose and
lawful basis. An imported contact is not marketing consent.

## Review contact collisions

1. Open **CRM → Review collisions**.
2. Compare the existing subject with incoming name, email, organization, role,
   source, and tags.
3. Choose **Accept** only when the records represent the same real subject and
   the proposed link preserves correct event semantics.
4. Choose **Reject** when they are different people or organizations.
5. Choose **Skip** when the evidence is not sufficient; investigate outside the
   collision screen and return later.
6. Confirm the resulting CRM subject and timeline.

Collision decisions affect future relationship composition. Do not accept a
collision merely to remove it from the queue.

If a collision decision is refused, reload the queue and compare the details
again before accepting, rejecting, or skipping. Collision review covers the
site organization shown in the queue.

The read-only **Needs repair** count shows stored collisions whose details need
repair before they can be reviewed. These rows cannot be accepted, rejected,
or skipped through the normal queue until repaired. The count does not change
their status, and other collisions remain reviewable.

For repeated refusals or rows needing repair, route the issue to your
operational support team through **Outreach → Support**, using the appropriate
queue. Follow [Triage and resolve a support case](#triage-and-resolve-a-support-case)
to track the investigation and resolution.

## Add notes, tasks, and tags

1. Open the correct CRM subject detail.
2. Add a **Tag** for a stable operational classification, such as a campaign,
   priority, or follow-up cohort.
3. Add a **Note** for concise event-relevant context that should remain with the
   relationship workspace.
4. Add a **Follow-up task** with a clear action and due date when work remains.
5. Mark the task complete only after the action is actually finished.
6. Check the activity timeline to confirm the change.

Notes and tags are not public event content. Avoid secrets, payment-card data,
identity documents, irrelevant personal details, or copied private
correspondence. Use a support case for an inbound service conversation.

## Use the sponsorship pipeline

Open **CRM → Pipeline** for the event's sponsorship portfolio and revenue views.

1. Review deals by stage and investigate the unmatched bucket.
2. Open a deal and verify organization, primary contact, source, stage,
   pipeline amount, actual/plan/target context, open tasks, support cases, and
   deliverables.
3. Move the deal to a new stage only when the relationship has reached that
   stage in reality.
4. Add the next follow-up task and due date.
5. Keep pipeline amount, recorded sponsorship revenue, sponsorship plan, and
   event target conceptually separate.

**Expected result:** the portfolio view shows current stages and next actions;
the revenue view aggregates the saved event and deal values. A pipeline amount
is a forecast, not proof of signed contract, payment, or recognized revenue.

## Record an invoice sent outside ConferenceOS

On a sponsor deal page, or an expanded sponsor in the event sponsorship view,
use **Invoice sent** to record an invoice you have already sent. The date defaults
to your browser's local calendar date. Choose a date and optionally enter an
invoice reference, then select **Save invoice tracking**. References allow up to
120 Unicode code points; leading and trailing whitespace is removed.

Edit either value and save again to correct the record. **Clear invoice tracking**
clears both values together. Each change is recorded in the sponsor's CRM activity
history with the organizer, timestamp, and previous/new values.

The pipeline board and portfolio show **Invoiced** when an invoice sent date is
present and payment is not recorded. Recording or clearing an invoice does not
change payment status or pipeline stage, send email, or generate an invoice.

## Create and fulfill a sponsorship

![ConferenceOS sponsor portal](../../public/help/images/1.0/sponsor-portal.jpg)

_Figure 2 — The sponsor portal summarizes event, organization, level, payment
state, benefit usage, and readiness for an event-specific sponsor association._

1. Open **Partners → Sponsors** and confirm the event.
2. Associate the intended organization and contact with the correct sponsor
   level.
3. Record payment state only from authoritative evidence; do not infer it from
   pipeline stage.
4. Configure public company profile, logo, description, links, offers, physical
   booth, and virtual-booth assets.
5. Assign benefits, pass allotment, and deliverables independently.
6. Provision portal or claim access only for the intended organization and
   event.
7. Review the public sponsor page and sponsor portal using the appropriate
   signed-out or sponsor access path.

Private contracts, internal notes, support conversations, and payment-provider
details must not appear on public sponsor pages.

## Track sponsor deliverables and attendee leads

1. Open the sponsor's CRM or sponsorship detail.
2. Review each promised deliverable and its owner, due date, and completion
   evidence.
3. Add or update the deliverable without removing unrelated CRM notes, tasks,
   tags, timeline, pipeline controls, enrichment, or support history.
4. Use the lead-capture workflow only for the intended sponsor and event.
5. Share consented attendee-list access only when the attendee explicitly
   allowed sponsor sharing and the sponsor is entitled to that benefit.
6. Revoke or replace exposed capture and pass-claim links.

A sponsorship does not create blanket permission to market to attendees.
Withdrawn consent must be honored, and downloads remain audit-relevant copies.

## Manage community partners and vendors

Use **Partners → Partners** for community relationships published or tracked as
event partners. Use **Partners → Vendors** for operational suppliers.

1. Create or select the organization within the current event.
2. Record the role, primary contact, public assets, internal owner, and next
   task appropriate to that relationship.
3. For a public partner, verify logo, description, URL, tier, and publication
   state signed out.
4. For a vendor, track operational scope, status, contact, and event-relevant
   work without exposing contracts or credentials publicly.
5. Link support or CRM history when the product offers it instead of copying
   conversation text into multiple places.

Partner, vendor, and sponsor roles are distinct. Do not promote one into
another merely to obtain a portal or public placement.

### Review community partner applications

Use **Partners → Partner applications** to review groups that applied to
partner with the event. You need to manage that event to see the queue.

1. Filter by **Pending**, **Approved**, **Declined**, or **All**. Each filter
   shows its count. The queue shows 50 at a time, newest first. Use **Older**
   and **Newer** to reach the rest.
2. Select a group name to open its application. Check the website, the
   description, and every proposed organizer.
3. Decide:
   - **Approve** opens the approval choices. Pick one, then choose
     **Confirm approval**.
     - **Create a new partner** makes a community partner with the group's
       name. Enter its **Pass limit**, the number of free passes it may give
       out. You can change the limit later under **Community Partners**.
     - **Attach to a partner already in this event** adds the group to a
       partner you pick from the list. Use this when the group is already a
       partner here. Nothing is ever matched by name for you.
     - **Member discount code** is optional and appears for a new partner
       when the event has codes that no other partner holds.
   - **Decline**, then **Confirm decline**.

   The application records who decided it and when. Closing the application
   or opening another cancels an unconfirmed decision.

Approving does all of this at once or none of it:

- Creates the partner, or attaches the group to the one you chose.
- Adds every proposed organizer as a contact. Contacts already on an
  existing partner are kept, and its primary contact stays primary.
- Starts a draft partner page. A group name longer than 120 characters is
  cut to fit the page name, and characters a page name cannot hold (such as
  `<` and `>`) are left out. If nothing usable is left, the draft is named
  "Community partner". You or the partner can edit the page name. An existing
  partner's page, draft or published, is left exactly as it is.
- Sets the pass limit for a new partner. An existing partner keeps its
  limit, its issued passes and its discount code.
- Links the member code you picked. The partner sees it in its portal. It
  does not appear on the public page unless you publish it separately.

Approving itself creates no accounts. Once the approval is saved, each
organizer is sent a separate invitation to the partner portal. Sending
happens shortly afterwards, in the background, and one organizer's invitation
failing does not hold up the others. A person who already has an account gets
a sign-in link by email; anyone else gets an invitation to create one.

### Follow and retry organizer invitations

Open the approved application. Each organizer shows one status:

| Status | Meaning |
|---|---|
| Invitation waiting to be sent | Queued. The queue is checked every 15 minutes. An address that has reached its invitation limit waits until the limit allows another. |
| Sending invitation | Being sent now. |
| Invitation sent | Sent and not yet accepted. It is valid for 24 hours. |
| Invitation accepted | The organizer has signed in. |
| Invitation failed | The sign-in service refused it and nothing was issued. You can retry. |
| Invitation expired | It was not accepted within 24 hours. You can retry. |
| Invitation revoked | It was withdrawn. It is not sent again from here. |
| Already invited for this partner | Another application named the same person for the same partner, and that invitation stands. No second one is sent. |
| Needs checking before it can be resent | Sending was interrupted or got no clear answer, so it is not known whether an invitation went out. It is not resent automatically. Ask the organizer whether one arrived, or contact support. |

Select **Retry invitation** beside a failed or expired invitation to send a
new one. The old invitation stops working. A retry is refused, with nothing
sent, when the same address was invited less than 15 minutes ago or three
times in the last 24 hours. An accepted or revoked invitation is never sent
again, and a retry never creates a second account, discount code, pass limit
or seat. An invitation the same person holds for another event is not
affected.

An approval is refused, with nothing changed, when:

- Another community partner or affiliate organization in the event already
  has the group's name. If it is a community partner, attach the group to it
  instead. An affiliate organization cannot be picked here, so rename one of
  the two first.
- The partner you chose already has a signed-in account or a live
  invitation and the application adds a new address. Adding it would widen
  that account's access. Add the contact from the partner's own record.
- The partner you chose has a primary contact with no name or no valid
  email address, no other contacts, and the application adds a new one.
  Approving would replace that primary contact. Complete it on the partner's
  own record first.
- The discount code belongs to another event, is a scholarship code, or is
  already linked to another partner.

Declining creates no partner and no portal access, and it sends nothing to
the applicants. Contact them yourself if they should hear back.

A decision cannot be undone from this page. If another organizer decides
the same application first, yours is refused and nothing changes. Decisions
are not saved while an event is in Demo Mode.

### Community partner codes, passes, and portal

Each community partner can have its own discount code for their members
(`ORGNAME25` by default), a public partner page, staff passes, and the same
partner portal sponsors use.

1. Open **Community Partners** and choose **Code, passes & portal** on a row.
2. **Community code:** accept or edit the suggested code, then choose
   **Create code**. It is 25% off, has no use limit, and doesn't expire, and it
   also shows up in Discount Codes. To create codes for every partner that
   doesn't have one, choose **Create 25% codes for N partners**. A name that is
   already taken is skipped and reported, never reused. To use a code that
   already exists instead, pick it in the row's **Discount code** column.
3. **Partner page:** `/events/<event>/partners/<partner-name>`. By default its
   **Register** button is plain and the page does not show the code: the partner
   shares it with their members from the portal, or as a link like
   `/events/<event>/register?code=CED25`, which opens registration with the
   code applied. To put the code in the partner page's button instead, check
   **Apply the code from the partner page's Register button**. Anyone who
   opens the page can then see and use the code, so the panel warns you, and
   warns again for capped codes and discounts of 50% or more. While the box is
   checked and the code is usable, the button reads **Register with 25% off**
   and the page asks search engines not to index it. Linking a different code,
   creating one, or unlinking it turns this off again, so each code's
   warnings are reviewed before it goes public. Demo events never show
   the code. Partner pages have no Register button once the event is closed or
   when the event sells tickets on an external site.
4. **Staff passes:** set the number here, or leave it blank to use the
   Community Partner level's default. The partner makes claim links for them
   in their portal.
5. **Partner portal:** choose **Invite to portal** to email the primary
   contact. The portal shows the partner's code and a link to share: the
   partner page when its button applies the code, otherwise the registration
   link.

The benefit checklist and booth details stay on the partner's card in
**Sponsorship → Sponsors**.

## Configure support queues and routing

Support is an event-scoped inbound work system. Provider and Google Workspace
routing determine what reaches ConferenceOS; support settings determine the
event queue and handling after receipt.

1. Open **Outreach → Support → Settings**.
2. Review queues, routing rules, fallback behavior, recipient addresses, and
   permitted event aliases.
3. Prefer deterministic event addressing, such as the configured event alias,
   over guessing solely from message text.
4. Keep a generic fallback queue for mail that cannot be assigned safely.
5. Test with approved messages that cover the intended event alias, generic
   fallback, thread replies, and an unknown sender.
6. Confirm the resulting event, queue, priority, thread, and CRM link before
   enabling broader use.

Provider credentials, DNS, Workspace routing, and production mailbox changes
remain operator-controlled. A UI setting cannot make an unconfigured provider
receive mail.

## Operate the cross-event Sponsors inbox

Use **All events → Sponsors** to triage sponsor mail whose destination event is
not yet known or whose queue spans the installation.

1. Review the recipient alias, sender, subject, priority, thread, and current
   event assignment before linking any CRM record.
2. Prefer an explicit event alias or preserved thread assignment over message
   keywords and display names.
3. If the evidence identifies an event, transfer the complete case to that
   event's Sponsors queue and read back the destination.
4. Leave ambiguous mail in the cross-event inbox until an organizer can confirm
   the destination.
5. Verify that the full thread remains intact and that an unknown sender did not
   create an `EventSponsor` automatically.

The cross-event inbox is a safe holding and routing surface, not a shared CRM
record. Event-private notes and sponsor relationships remain event-scoped.

## Triage and resolve a support case

1. Open **Outreach → Support** and choose the correct queue.
2. Read the sender, recipients, subject, thread, event, priority, assignee, and
   any linked CRM person or organization.
3. Assign the case and update priority based on the event's service policy.
4. Add internal notes separately from any external reply.
5. Link the canonical CRM subject when the identity is supported by the message
   and event semantics.
6. Resolve the case only when the attendee, sponsor, or partner issue is
   complete; reopen it if new thread activity makes more work necessary.

**Expected result:** the complete conversation remains one thread and the case
appears in relevant CRM support history without converting private content into
public profile data.

If a reply reports "Email delivery outcome unknown. Check delivery before taking
manual action.", check the provider's delivery records before any manual follow-up.
The reply is not recorded as sent without a provider success ID. Repeating the
same reply with unchanged delivery settings and thread position retains its delivery key;
the warning does not mean the provider refused the message.

## Transfer a case between event or sponsor queues

1. Open the case and inspect its current event, queue, sender, organization,
   and thread history.
2. Choose the destination event and queue explicitly.
3. Reconfirm that the destination exists and is still eligible immediately
   before transfer.
4. Apply the transfer once and read back the new event and queue.
5. Verify the thread remains intact and the related CRM/support views agree.

Do not route based on an untrusted alias header alone. A conflicting sender or
organization must not be allowed to force a sponsor relationship, and a null or
arbitrary organization must not disable identity safeguards.

## Handle unknown sponsor senders safely

1. Let the message enter the configured Sponsors or fallback queue.
2. Search CRM and sponsorship records using event, sender, domain, and known
   organization evidence.
3. If no canonical sponsor relationship exists, keep the support case
   unlinked or link it only to a verified general contact.
4. Ask an authorized organizer to create or confirm the sponsor association
   through the normal sponsorship workflow when appropriate.

An inbound message must never silently create an `EventSponsor`. Email is
evidence for triage, not authority to grant sponsor status or benefits.

## Troubleshoot CRM and support

- **A saved view cannot be created during competing changes:** after bounded
  retries, the message is "Saved view could not be created because another
  change was in progress. Try again." Retry the save. The limit remains 25
  saved views per event and owner. Creation and its audit entry commit together;
  if the audit cannot be recorded, the view is not saved. The audit excludes the
  view name, filters, and sorting values.
- **A person appears twice:** search source roles and use collision review; do
  not delete a legitimate source record to make the UI cleaner.
- **An import creates no attendees:** expected—CRM prospects are outreach
  contacts, not registrations.
- **A sponsor is missing from pipeline:** verify the event-specific sponsor
  association, stage, and canonical organization link.
- **A subject detail lacks a panel:** the panel may not apply to that subject
  kind, or its service can be unavailable; do not fabricate data to expose it.
- **Mail lands in fallback:** verify the exact recipient alias, event mapping,
  routing precedence, and Workspace/provider delivery.
- **A reply creates a new case:** compare message/thread identifiers and
  preserved recipient data; do not merge unrelated conversations by subject
  line alone.
- **Transfer fails:** reload the destination state and retry only after
  confirming it still exists and is permitted.

## Duplicate people checks

Before ConferenceOS adds a person to an event, it checks whether that event
already has an active registration under the same email. One person should
never end up holding two tickets for one event.

### What the checks catch

A registration matches when it's for the same event and uses the same email.
Capital letters don't matter, and spaces, tabs and line breaks around an email
are ignored, so `Jane@Example.com ` and `jane@example.com` are the same email.

Only confirmed, checked-in, and disputed registrations count as a match. These
don't count:

- cancelled registrations, including refunded ones;
- unpaid checkouts, including unpaid invoices. Someone who leaves card checkout
  without paying can come back to the form and try again;
- unclaimed seats in a group order, which carry the buyer's email until someone
  claims them.

### What happens when someone registers twice

The same thing happens whether or not the person is signed in.

| Where the person is added | What happens |
| --- | --- |
| Public registration or invoice request | No second registration. They see "You're already registered for this event with this email. We've sent your ticket details to that address." |
| Group seat, invitation, or sponsor pass claim | The claim stops with the same message. The seat, invitation, or pass stays unclaimed. |
| Scholarship or media approval | Organizers see "This person already has an active registration for this event under the same email, so no second ticket was created." The application stays undecided and no email goes out. |
| API (`POST /api/v1/events/{slug}/registrations`) | Returns `409` with code `ALREADY_REGISTERED`. |
| Buying a group order | Not checked. A buyer who already has a ticket may be buying seats for their team. |

Whenever the "already registered" message appears, the existing registrant
gets a short email with the event name and a link to their registration. It
goes to the address on the registration, never to the address typed into the
form, and at most once every 10 minutes per email and event.

Because the message is plain, anyone who types an email into a registration
form can tell whether it's registered for that event. This was a deliberate
choice: the message is clearer for attendees, most event sites work this way,
and the ticket details still go only to the registrant.

Registering again while signed in with that email verified also links any
imported or unowned registration for it to their account, so they can see
their ticket. Nobody else gets that link.

A talk proposal from an email that already sent proposals for the event is
still accepted, because people often propose more than one talk. When the
person is signed in with that email verified, the confirmation tells them how
many earlier proposals we have from that email. Nobody else sees a count.

To find the registration that already exists, open the event's
**Registrations** page and search for the email.

### Why accounts aren't merged automatically

Sign-in accounts live in Clerk, not in ConferenceOS. Someone who signed up with
two different emails has two Clerk accounts, and ConferenceOS can't be sure
they belong to the same person. Merging the wrong two accounts would hand one
person's tickets and history to someone else, so nothing merges on its own.

The account owner removes a duplicate sign-in account in the Clerk dashboard.
After that, the person signs in with the account they kept.
