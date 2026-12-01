# Outreach, promotions, analytics, and reporting how-to

This chapter explains organizer messaging, audience review, moderation,
promotion asset packages and campaign pages, ESP integration, revenue and
budget views, analytics, traffic, reports, tokenized report sharing, and the
activity feed. It does not authorize an external send, ad spend, or provider
account change.

![ConferenceOS promotion operations](../../public/help/images/1.0/promoter-operations.jpg)

_Figure 1 — Promotion operations package campaign assets and attributed links;
the ad platform still owns campaign creation and spend._

## Understand the outreach boundaries

ConferenceOS separates four related jobs:

- **Messaging** drafts, targets, schedules, and sends event communication when
  an email or SMS provider is configured.
- **Support** handles inbound operational conversations.
- **Promotions** creates reusable copy, assets, campaign landing pages, and
  UTM-tagged links.
- **Reports and analytics** summarize ConferenceOS and approved provider data.

A generated asset is not a sent message. A saved broadcast is not delivery
evidence. A campaign package is not an ad campaign. A dashboard number is only
as complete as its source data and date range.

## Draft an email or SMS broadcast

1. Open **Outreach → Messaging** for the correct event.
2. Choose email or SMS only when the corresponding provider is configured.
3. Select a saved audience or build the narrowest intended segment.
4. Preview the audience label and count; inspect representative recipients.
5. Write or select the template, subject, sender identity, and body.
6. Preview rendered links, personalization, opt-out behavior, and mobile layout.
7. Save the message as a draft.

**Expected result:** the draft stores content and audience rules without sending
until the explicit send or schedule action is confirmed.

**Sender address:** email broadcasts and test sends go out from the **From
email** and **From name** set on the event's **Integrations → Resend** page. If
those are blank, the deployment's default sender is used with the event name as
the display name. A saved **From email** that is not a valid single address
is ignored, and the send uses the deployment's default sender address instead.
The address must be on a domain verified with the email provider, or the send
is rejected.

## Test, schedule, and send a broadcast

External communication is an outward-facing act. Use the event's approved
operator and recipient process.

1. Send a test to an approved address or number.
2. Verify sender, subject, formatting, links, images, timezone, and preference
   behavior in the received message.
3. Reopen the draft and reconfirm the event, audience, count, channel, and
   content immediately before send.
4. Choose the approved send time or send-now action.
5. Confirm once; do not double-submit while the durable job is queued.
6. Read back broadcast status and provider delivery/failure evidence.
7. Follow up on failures through the intended operational workflow.

A queue acknowledgement means the job was accepted for processing, not that
every recipient received or opened the message.

## Review audience and consent before outreach

1. Confirm the audience's event, source, segment criteria, and current count.
2. Exclude withdrawn, suppressed, bounced, or otherwise ineligible recipients
   as required by the event and provider.
3. Distinguish operational communication from marketing permission.
4. Check that sponsor sharing and attendee-directory choices are not being
   repurposed as unrelated broadcast consent.
5. Export only when the destination and purpose are approved.

Never use a CRM import, sponsor relationship, ticket purchase, or volunteer
signup as automatic blanket consent for all outreach.

## Moderate public content and conversations

Open **Outreach → Moderation** when the event exposes reviews or other content
that can require organizer action.

1. Filter to the relevant event content and read enough context to understand
   the report or policy concern.
2. Apply the event's published moderation policy consistently.
3. Hide, restore, or escalate using the supported action.
4. Preserve the internal reason or audit context where offered.
5. Recheck the signed-out public surface.

Moderation controls visibility; it does not prove a statement true or false and
should not erase evidence needed for incident response.

## Create a promotion asset package

1. Open **Outreach → Promotions**.
2. Define audience, offer, channel, dates, budget owner, and success metric.
3. Generate or assemble headlines, body copy, call-to-action text, optional
   images, and the event landing URL.
4. Review factual claims, dates, pricing, policy language, brand assets, and
   event scope.
5. Preserve UTM parameters when copying or exporting the final link.
6. Download or hand off the approved package to the campaign operator.

Generated copy is a draft. ConferenceOS does not create a campaign or spend
money in an ad platform merely because an asset package exists.

## Create and verify a campaign landing page

1. In Promotions, create a campaign page with a stable campaign slug.
2. Add the approved headline, body, call to action, audience label, and event
   destination.
3. Save and open `/events/<event-slug>/c/<campaign-slug>` signed out.
4. Test the CTA and verify that the URL preserves intended attribution.
5. Confirm the page contains no private segment definition, bearer report link,
   or unapproved personal data.

**Expected result:** the landing page is a public, event-scoped acquisition
surface. It does not bypass ticket eligibility or registration rules.

## Connect an ESP or campaign-status integration

1. Confirm the provider is configured by the instance operator; do not paste a
   secret into an ordinary event field.
2. Open the event's **ESP** or **Integrations** surface.
3. Choose the supported account/list/audience mapping for this event.
4. Test the connection using a non-destructive status or list operation.
5. Compare a sample and count before enabling a sync.
6. Record the direction and ownership of the sync so operators know which
   system is authoritative.
7. On the event ESP page, set **CFP submission tags** if new talk proposals
   should wear something other than the default "{event start year} Speaker
   Submissions". Leave the field blank to keep that default.

An account toggle permits supported connection tests or status management; it
does not authorize new ad spend, pricing, audience expansion, or campaign
creation.

## Read revenue and budget views

Use **Finance → Revenue** for recorded event revenue summaries and **Finance →
Budget** for planned/actual expense tracking.

1. Confirm the event and reporting currency.
2. Set the date range or category filters.
3. Separate registration revenue, sponsorship revenue, refunds, discounts,
   fees, pipeline estimates, budget, and actual expense.
4. Trace a surprising total to its underlying registration, sponsorship, or
   expense records.
5. Export only after reconciling source data and report period.

ConferenceOS operational views are not a replacement for provider settlement,
bank records, accounting policy, or financial close. Pipeline value and targets
are not recognized revenue.

## Read analytics and traffic

Open **Overview/Analytics** for event performance and **Operations → Traffic**
for views per day, popular pages, and referrers.

1. Verify event, timezone, and date range.
2. Note whether a metric is based on ConferenceOS records, configured tracking,
   or an external provider.
3. Compare registrations, attendance, traffic, acquisition attribution, and
   outreach delivery as separate measurements.
4. Investigate sudden zeroes or spikes before sharing them.
5. Record the filter and as-of time with any exported conclusion.

![ConferenceOS organizer event overview](../../public/help/images/1.0/organizer-event-overview.jpg)

_Figure 2 — Readiness and performance signals are operational summaries; each
must be interpreted in its event and data-source context._

The first-party tracker records page views and campaign/click-ID attribution
only after the visitor accepts optional tracking. Before acceptance it records
nothing, including aggregate page counts. Registration receives visitor, UTM,
and click-ID attribution only when consent is still granted. Declining through
**Cookie preferences** stops tracking and new registration attribution on the
next request when the browser saves the choice; historical records remain.
The `__Host-cos_consent` cookie requests a one-year lifetime, but browser
privacy controls may shorten it. Safari can limit this script-written cookie
to seven days. After expiry, the server stops new page-view recording and
registration attribution until acceptance. The banner asks again on the next
page load or when Cookie preferences is opened; already-loaded third-party
scripts may continue until reload. Existing visitor/UTM cookies remain dormant until their own
expiry, an explicit decline, or a fresh acceptance. Accepting from an undecided or declined state sets the host-only boolean
`__Host-cos_consent_reset` flag. The next accepted tracking POST mints a fresh
visitor ID, drops old UTM/referral cookies, and removes the flag. Until then,
registration ignores stored attribution. Legacy `marketing-consent` and
local-storage-only choices are ignored and require a new choice.
Acceptance captures only the current URL: if a visitor leaves the campaign
landing page before accepting and the next URL has no campaign parameters,
the original UTMs and click IDs are lost. No landing parameters are retained
before consent.
Referral-cookie attribution and referral click counting also require consent.
`cos_ref` lasts up to 90 days; `cos_ref_counted` deduplicates clicks for up to
24 hours. Decline expires both along with visitor/UTM cookies. Other tabs reload
when notified of withdrawal; if both browser notification channels are blocked,
those tabs need a manual reload to stop already-loaded third-party tags.
Operational check-in, dashboard, speaker, sponsor, reviewer, promoter, and report
routes, including event reviewer queues and invitations, do not load optional trackers or show the banner on canonical or custom domains. This follows the rendered route, regardless of URL prefixes or trailing slashes.

Missing provider configuration, blocked tracking, consent choices, and date
boundaries can make an accurate dashboard incomplete.

## Generate and export a report

1. Open **Operations → Reports**.
2. Choose the report whose definition matches the question, such as
   registrations, attendance, sponsors, volunteers, vendors, messaging, or
   attribution.
3. Confirm the event, filters, date range, grouping, and column meanings.
4. Preview the result and investigate unexpected blanks or totals.
5. Export only the necessary format and fields.
6. Store, transmit, and delete the file according to its most sensitive data.

The report is a point-in-time result. Dynamic source records can change after
export, so include an as-of time when decisions depend on it.

## Share a tokenized report safely

A route such as `/reports/<report-token>` grants access without an organizer
sign-in. The complete URL is a bearer credential.

1. Generate the event-scoped report link for the intended recipient and report.
2. Open it in a signed-out window and confirm the event, title, date range, and
   exposed fields.
3. Send it through an approved private channel.
4. Tell the recipient not to paste it into public documents, screenshots, or
   unapproved AI tools.
5. Revoke or replace the link if it is exposed or no longer needed.

## Use the activity feed for operational awareness

1. Open **Operations → Activity**.
2. Filter registration, webinar import, media, sponsor, speaker, asset upload,
   and CFP-decision categories as needed.
3. Open the linked organizer record to investigate; a feed row is a pointer,
   not the full authoritative record.
4. Paginate when the incident or decision predates the first page.
5. Keep personal hide preferences separate from event-wide state.

The feed reads recorded domain events. The absence of a row is not proof an
operation never occurred when that feature has not yet emitted a unified event.

## Troubleshoot outreach and reporting

- **Email or SMS is disabled:** confirm provider configuration; a visible page
  cannot substitute for a server credential.
- **The audience count is wrong:** recheck event, segment criteria, suppression,
  dynamic membership, and representative recipients.
- **A broadcast is queued but not delivered:** inspect durable job and provider
  evidence instead of sending the draft again.
- **Attribution is missing:** verify the exact UTM-tagged URL survived every
  redirect and that the registration completed.
- **Revenue differs from the provider:** compare reporting period, currency,
  fees, refunds, payment state, and settlement timing.
- **Traffic is zero:** check date range, event route, tracking configuration,
  consent, and whether the metric comes from server records or a provider.
- **A shared report returns an error:** verify the complete token, revocation,
  report availability, and event; do not guess or alter the token.

The browser reads `document.cookie`; the server reads the raw Cookie header.
Both use the same parser.
Tracking requires every `__Host-cos_consent` value to be exactly `granted`.
Any exact `denied` wins; encoded, malformed, unknown, or absent choices do not
grant consent. The cookie uses Secure, Path=/, and no Domain attribute, so
browsers reject parent-domain or path-scoped copies. The old generic cookie is
left untouched. If a browser cannot save a choice, its previous saved choice still applies. With no saved choice, Decline
dismisses the prompt for the mounted page while tracking remains off; Accept
leaves it open. A failed change of a saved choice also leaves the prompt open.
