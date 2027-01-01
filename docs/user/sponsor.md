# Sponsor guide

ConferenceOS can publish sponsor tiers, prospectus information, sponsor
profiles, virtual booths, offers, and event-specific sponsor portals. The
organizer owns every sponsor assignment and decides which capabilities are
enabled.

![ConferenceOS sponsor portal](../../public/help/images/1.0/sponsor-portal.jpg)

_Figure 1 — The sponsor portal summarizes the event, sponsorship level,
payment state, benefit usage, and a readiness checklist._

## Public sponsor information

Open `/events/<event-slug>/sponsors` to see sponsor information published for
the event. A detail page is scoped to that event; a relationship or portal from
one event must not reveal another event's private sponsor work.

The event may publish a prospectus at
`/events/<event-slug>/sponsors/prospectus`. Public pages are marketing surfaces,
not proof of contract terms, payment, or benefit fulfillment.

## Sponsor access

Open `/sponsor` to see your sponsorships. Choose a company and event to
open its dashboard. An active sponsor administrator can manage the specific
sponsorship they were assigned, even if they also use their account as a
speaker or reviewer. Being a booth representative alone does not open the
dashboard. Removing an administrator assignment ends that access.

A sponsor morning brief requires a verified email address for the account
with access to that event. If you manage several companies at the same event,
your in-app brief groups their booths and open tasks by company. Your scheduled
email combines only the companies where that verified address is the primary
contact and your account has access. Open the sponsor portal to choose a
dashboard. If a company is missing, check your account and contact details
with the organizer.

Scheduled sponsor briefs use a general greeting. Text reminders require SMS
consent on your active event registration with the same account, email and
phone number. Push notifications go only to active devices linked to that
account and email address. Your communication preferences still apply.
If account verification stays unavailable after retries, the event skips
scheduled sponsor briefs for that morning. Other event roles remain eligible
for their own briefs.

The portal can include:

- a sponsor success checklist;
- level, payment state, and benefit usage;
- company profile and public virtual booth content;
- company contacts, for active sponsor administrators;
- offers and booth assets;
- physical booth selection when inventory is published;
- complimentary-pass claim links, remaining allotment, and venue check-in status;
- a community discount code when the organizer links or creates one for the
  partner, plus a link to share that applies it: your partner page if the
  organizer has its Register button apply the code, otherwise a registration
  link;
- captured leads and consented attendee-list access when enabled.

Availability varies by sponsorship level and event configuration.

## Check package deadlines

Open the sponsorship for the company and event you want to check. Under
**Package deadlines**, each item shows the organizer’s current status and
the due date in the event’s time zone. **No deadline set** means the
organizer has not assigned a date. A waived item requires no further action.

Refresh the dashboard to see changes. Contact the organizer to correct a
status or ask how to send materials. Checking off a benefit does not change
the organizer’s record.

## Edit your company profile

After onboarding, sign in at `/sponsor` and open an event where you are an
active sponsor administrator. Choose **Edit profile** under **Company profile**.
The invitation is only for setup. A booth assignment or a company contact
record alone does not grant editing access.

Your company name, website, description and shared logo apply across events.
Enter an HTTPS logo URL or, when uploads are available, choose a PNG, JPEG
or WebP file up to 4 MB. Clear the logo field to remove the shared logo.

Check **Public preview** before choosing **Save changes**. It shows both the
shared logo and the logo this event will use. Events with their own logo,
including one set during onboarding, keep it. Other events inherit the shared
logo. Uploading a file changes the preview only. **Cancel** discards the
draft. Saving does not publish a hidden sponsorship.

## Save and publish a community partner page

After onboarding, sign in at `/sponsor` and open your community partner
event. Find **Partner page** below the sponsorship dashboard. Only active
community partner administrators for that event can open it.

The partner page is separate from the shared company profile. It holds the
public name, logo, description, website, social links and call to action for
that event only. Saving a draft does not
change the published page. Choose **Preview** to check the public fields,
**Save draft** to persist them and **Publish saved draft** to publish that
revision. If another administrator saved first, your unsaved text remains
visible; copy any edits you want to retain before choosing **Discard edits
and reload**. Removing your administrator assignment ends this access. Your
first save records the address your page already had, however long the
partner name is, and holds it for you so a later partner cannot take it.

## Manage company contacts

Open an event where you are an active sponsor administrator and find
**Company contacts** below your company profile. Contacts belong to your
company, so the same list appears for each of its events. A booth assignment
or a contact record alone does not show this panel.

- **Add contact** records a name, email and role. It does not give that
  person portal access or send them anything. Ask the event organizer to
  invite them.
- **Edit** changes the name, role or email. Changing the email ends the
  portal access that came from an invitation to the old address. The new
  address needs its own invitation.
- **Delete** removes the contact and ends the portal access that came from
  their invitation. An administrator the organizer assigned directly keeps
  that assignment until the organizer removes it.

Access follows the email address, not the row. If the same address is on the
list twice, editing or deleting one entry leaves that access in place; it
ends when the last entry with that address is changed or removed. If someone
else changed a contact's email while your page was open, the portal asks you
to refresh before you edit or delete that contact.

Your company always keeps one primary contact. You cannot remove the only
contact; add another first. Removing the primary contact makes the earliest
remaining contact primary. Removing or replacing your own contact ends your
own access as well. If your company has a single original contact from
before this list existed, adding someone new keeps that contact on the list;
it is never replaced. If that original contact has no usable name, you can
still add its own email address with a correct name. To add anyone else, or
if its email is unusable, ask the organizer to correct it first.

If your company sponsors multiple events, ask an organizer to change the
primary contact or their email address. That includes removing the primary
contact or making someone else primary. This keeps messages from other
events going to the same recipient.

If your company still has a legacy account link, ask an organizer to add
any new email address, including when editing a contact. You can still
edit names and roles. The portal also protects access and outstanding
invitations at other events and blocks addresses that would reactivate
an invitation.

## Complete the sponsor checklist

1. Confirm the company name, event, level, payment state, and primary contact.
2. Add or verify the public company profile, logo, links, and description.
3. Complete physical and virtual booth information before the organizer's
   deadline.
4. Review each included benefit and track it as the event instructs.
5. Generate pass claim links only for authorized recipients, and share each
   single-use link privately.
6. Confirm final public assets with the organizer before promotion.

A visible edit control does not guarantee write permission. In Demo Mode,
server guards reject sponsor mutations even when the full interface is shown.

When the organizer sets limits by ticket type, **Generate claim links** shows
only the types you can still issue. Conference and training passes have
separate limits and share your overall allotment. Other sponsors may also
be issuing links. If availability changes, check the updated counts before
trying again. A link does not reserve a seat in public registration.

## Send or change a guest pass

In **Your passes & benefits**, choose **Assign** on an unclaimed pass.
Enter the recipient's email and optionally their name. Choose **Assign and
send**. The recipient gets a new private link for that seat.

- **Delivery unconfirmed** means the address was saved but delivery could
  not be confirmed. Check the address and choose **Resend** on the same
  pass, even if you have no seats left to issue.
- Choose **Reassign** to change the recipient. Each send replaces the old
  link. Only the newest link works.
- **Revoke** releases an unused seat and invalidates the link. If delivery
  is unavailable, ask the organizer about eligibility before issuing a
  replacement.
- If another administrator changes the pass or a guest claims it, check
  the refreshed list before trying again. Claimed passes have no delivery
  or revocation controls.

The address shown for an open pass is the one your team entered. The
guest's registration email stays private.

## Claim a complimentary pass

If your sponsor emailed a pass, use the newest link. A resend or change of
recipient invalidates the earlier link. If the email is missing, ask your
sponsor to check the address and resend the same pass. If you already
registered, contact the organizer about changes.

Open your private link and complete the required fields. For a training pass,
choose a workshop if prompted. The event checks your sponsor's current
allowance and available seats again when you submit. If the pass becomes
unavailable, contact your sponsor before trying another link. A failed
claim does not register you or use a seat.

## Booths, offers, and assets

Use approved image, video, PDF, and URL assets. Check that links use HTTPS, that
you own or have permission to publish the content, and that the public booth
does not expose contracts, internal notes, credentials, or attendee data.

Physical booths become available after the organizer publishes inventory.
Your level may include a booth, the organizer may list your level for a
specific booth, or a purchased add-on may grant access. Size and level
restrictions still apply. Confirm your hold within 30 minutes. If eligibility
changes before confirmation, you can release the hold or ask the organizer
for help. Existing assignments stay visible.

## Leads and attendee consent

Sponsor access is not blanket permission to access or market to attendees.
The **Consented attendee list** appears only when your sponsorship includes
the event-wide report and you still have access. Booth leads, session scans
and attendee consent alone do not grant report access. Each request checks
your current package and access again before reading attendee details.

Only attendees who explicitly consented to sponsor data sharing may appear in a
consented list. Withdrawn consent must be honored immediately, and downloads
are audit-relevant. Requesting a new list clears the previous results and
audit summary from the dashboard. If the request fails, retry for a fresh
list. Files you already downloaded are unchanged.

Scanning an attendee's badge at your booth is different: letting you scan
their badge is the attendee's consent to share their details with your
company, as the registration form tells them. The badge QR holds only a code,
never a name or email. A scan saves a lead with the attendee's name, email,
organization, and title unless sharing is off for that attendee. It is off when
they turned off badge-scan sharing (when registering or on their event privacy
page). If they never made a badge-scan choice, their sponsor data-sharing
answer decides: the scan saves their details only if they agreed to share them
with sponsors, and saves nothing if they declined, withdrew, or were never
asked. That covers an attendee who was never shown the badge-scan notice, such
as someone who got their ticket by transfer or from an Eventbrite import:
nothing is shared until they turn badge scans on, unless they had already
agreed to sponsor sharing for this event. A badge-scan choice they made always
counts over the sponsor-sharing answer. When sharing is off the device shows "Not saved" and
you get nothing about them. You get the same answer for a code that matches no
attendee. If a scan that saved a lead is retried after the attendee turned
sharing off, the device confirms it was saved earlier but shows none of their
details. A retried scan that saved nothing still shows "Not saved". If the device asks
you to scan again, the ticket changed while the scan was saving, for example
because it was transferred to someone else. A scan shares details with your
company only; it never adds the attendee to the consented list.

### Download booth leads

Open a sponsorship and choose **Download leads CSV** under **Captured leads**.
The file includes eligible contacts from every page of this sponsorship.
It contains first name, last name, email, company and job title as captured.
Separate conversations can appear as separate rows even with the same email.
The file excludes CRM enrichment, session scans and the attendee report.

Active sponsor administrators, site administrators and users with a verified
legacy company account and matching contact can download leads. A booth
assignment alone grants no export access. Downloads are unavailable in demos.

Manually entered contacts rely on verbal consent at the booth. Badge scans
require current sharing permission and a valid badge for the same holder.
The export can therefore contain fewer rows than the dashboard. Keep badge
disclosure records for as long as you keep leads. The system distinguishes
badge scans from manual entries through these records. It skips inconsistent
records. Each download records the account, sponsorship, event and row count.
If that audit fails, the download stops.

Use captured leads only for the purpose communicated at capture. Keep entered
CRM values separate from enrichment, follow the event's retention rules, and do
not upload attendee exports to unapproved AI or advertising systems.

## Get help

Contact the organizer for missing benefits, an incorrect level or payment
state, booth inventory, pass allocation, or portal access. Do not request
sitewide organizer access or attempt to reuse another sponsor's URL.

### Onboarding access

An organizer can invite more than one person to manage the same event
sponsorship. Each person redeems a separate invitation using their own
account. This opens the full sponsor portal for the company at that event.
It does not grant access to the company's other events. Finishing the
wizard or letting its link expire leaves the event membership in place.

Only the account that redeemed the invitation can resume onboarding while
its email remains a current sponsor contact. The link expires after 24
hours and stops working when onboarding is completed or the organizer
revokes it. Removing the last contact entry for an email address revokes its invitations
and the access they granted, including after onboarding. Other invitations
and independent event roles still apply. A booth representative who had
only booth access before the invitation returns to that role. Adding an
address back does not restore old invitations. Ask for a new one.

You can redeem an onboarding link with an account you already use as a speaker, reviewer, promoter, or check-in volunteer. Your existing role and its access stay as they are. Attendee and new accounts become sponsor accounts. Onboarding never grants event organizer or site administrator access. If you sign in again after a role change, open the onboarding page without the original link to resume. The emailed link itself works only once. Removing you as a sponsor contact ends your onboarding access but leaves your other roles in place.

The invitation opens the wizard for this company. The wizard accepts logo uploads only for the invited event. What the wizard saves is not limited to that event. The company name, website, description, and contacts are company-wide and show wherever this company appears, including its other events. Saving a logo updates both the company's shared logo and this event's logo. Any other event of this company that has no event-specific logo shows the new shared logo too.

If deleting a contact or changing an email address would end a grant at
another event, the wizard leaves the contact unchanged. Ask an organizer
to make the company-wide change. Removing an address can invalidate
pending invitations at other events too.

When a privacy request removes the account link from an invitation, the
access it granted ends immediately. Other invitations, independent
assignments and previous booth access still apply.

A company can also have an existing account link. It gives that account
access to all events the company sponsors while the account’s verified
email remains a current contact. Removing the last verified contact for that account
clears the company link. If the sign-in service confirms the linked account
no longer exists, the contact removal clears that obsolete link too. If
verification fails, the edit stays unsaved and you can retry.
Separate event administrator assignments still apply. An
organization with both kinds of access appears once per sponsorship.
Adding a contact alone never grants portal or attendee export access.

If a sponsorship change reports “Request conflicts with current resource state”, refresh the page and try again.

“Booth is retired and read-only” means the booth cannot be changed; choose another booth or contact the organizer. “This add-on is sold out.” means its inventory is exhausted; choose another add-on or contact the organizer. Unexpected failures show “Something went wrong”.

## Apply as a community partner

On a published public event’s **Partners** page, choose **Apply to be a community partner**. Enter your group name and add the organizers who represent it. Use a different email address for each person. The first organizer receives the receipt.

The on-screen confirmation means the application was saved even if email delivery fails. If the connection drops, retry on the same page. Submitting an application does not issue invites, reserve tickets or grant portal access.
