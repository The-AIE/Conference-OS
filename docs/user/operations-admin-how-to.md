# Operations, projects, integrations, and administration how-to

This chapter explains event projects, teams, reports/readiness, navigation,
integrations, data requests, site administration, Demo Mode, and AI-agent
access. It is for authorized organizers and instance operators; individual
accounts see only the actions their permissions allow.

## Understand event and site scope

Event routes under `/organizer/events/<event-slug>` change one event. Site
administration under `/organizer/admin` can affect the installation, provider
status, or access model across events. Confirm both the event and the permission
boundary before every configuration change.

The presence of a page is not authority to perform a secret, billing, legal,
schema, destructive-production, or outward-facing action. Those operations keep
their explicit owner and operator gates.

## Search organizer records without crossing event boundaries

1. Open **Organizer search** and choose the event whose records you need.
2. Enter a narrow name, email, title, organization, or other reliable term.
3. Review the result type before opening it; sessions, registrations, sponsors,
   CFP submissions, expenses, and vendors can share similar names.
4. Confirm the event name again on the destination record before taking action.
5. Refine or clear the query rather than assuming that no result means no record
   exists.

Search is deliberately event-scoped. Do not copy private results into another
event or broaden access merely to make cross-event discovery easier.

## Search within one event

1. Open **Search** inside the intended event workspace.
2. Enter a narrow name, email, title, organization, or other reliable term.
3. Review the result type before opening it; sessions, registrations, sponsors,
   CFP submissions, expenses, and vendors can share similar names.
4. Confirm the event name and source record on the result before taking action.
5. Refine or clear the query rather than assuming that no result means no record
   exists.

This search never crosses the current event boundary. Return to Organizer
search only when you need to choose a different event first.

## Run the event overview and readiness checklist

1. Open the event workspace root.
2. Review the current registration, attendance, program, budget, and readiness
   signals.
3. Open every incomplete or warning item and inspect its source record.
4. Assign an owner and due date through the appropriate project or CRM task
   workflow.
5. Recheck the overview after the underlying work is saved.

![ConferenceOS organizer event overview](../../public/help/images/1.0/organizer-event-overview.jpg)

_Figure 1 — The overview summarizes current event data; it is an operational
starting point, not proof that every launch requirement has been reviewed._

A warning is not automatically a blocker, and a green summary is not evidence
for external requirements ConferenceOS cannot observe.

## Moderate reviews across events

1. Open **Reviews** in the sitewide organizer navigation.
2. Filter by event, moderation status, and rating before reviewing a record.
3. Read the complete conference review or testimonial in its event context.
4. Approve only content suitable for the intended public use; reject content
   that violates policy or cannot be attributed safely.
5. Highlight a review only after its moderation status and event are correct.
6. Recheck the affected public or recap surface after saving.

Review moderation does not grant permission to disclose private attendee data
or reuse a quote outside its approved context.

## Manage event projects and team assignments

Use **Operations → Projects** for bounded event work that needs status, dates,
tasks, and ownership beyond a single CRM follow-up.

1. Create a project with a specific outcome, event, owner, and target date.
2. Add tasks small enough to complete and verify.
3. Assign only event members who need the work and data.
4. Update task and project state as work changes.
5. Use **Projects → Team** to review event assignments and remove stale access.
6. Close the project only after its outcome, not merely its task count, is
   verified.

Project assignment does not automatically grant site-admin, finance, support,
or check-in permissions. Manage access through the supported membership model.

## Configure the public navigation

1. Open **Operations → Navigation**.
2. Review event-header items and footer columns.
3. Add, label, reorder, hide, or remove only links that belong to this event.
4. Prefer event-local routes for ConferenceOS features and approved HTTPS URLs
   for external destinations.
5. Test every result signed out and on mobile.

Navigation controls discovery, not record visibility. A link to a protected
route remains protected, while deleting a link does not delete its destination.

## Configure sitewide navigation

Use **Site Admin → Navigation** for links that appear outside a single event.

1. Identify whether the item belongs in the site header or a named footer
   column.
2. Use a concise label and an approved internal route or HTTPS destination.
3. Order the item relative to the other installation-wide links.
4. Save, then test the home page and another non-event page signed out.
5. Verify the result on desktop and mobile and confirm that legal links still
   point to their intended documents.

Sitewide navigation affects every event hosted by the installation. It does not
replace event-level navigation and does not make a protected route public.

## Configure event integrations

1. Open **Operations → Settings**, then select the named provider section,
   such as **Slack** or **Discord**. For site-wide provider setup, open
   **Site Admin → Integrations** instead.
2. Read the displayed provider status before enabling event-level behavior.
3. Configure non-secret mapping such as account, list, channel, board, or
   trigger only for the current event.
4. Run the least-destructive available connection test.
5. Verify the provider-side result without printing or copying credentials.
6. Document which system is authoritative and how failures are handled.

Credentials stay in the deployment or provider's secret-management surface.
An unconfigured integration must degrade safely and must not be described as
active.

## Review site integration status

1. Open **Site Admin → Integrations**.
2. Read the provider's configured, unavailable, or attention-required state.
3. Open the dedicated provider page only when the installation owner has
   authorized configuration work.
4. Use a status or connection test that does not send customer-facing content.
5. Return to the integration hub and confirm the displayed state changed as
   expected.

The status page does not reveal secret values and does not authorize creating
accounts, changing billing, rotating credentials, or enabling outbound sends.

## Configure Slack or Discord notifications

1. Confirm the site operator has configured the provider credential.
2. In event Settings or Integrations, select the approved channel/server target.
3. Choose only the event triggers the destination should receive.
4. Send an approved test event.
5. Verify event name, link, content, and channel on the provider side.
6. Disable the integration if the channel changes or starts exposing event data
   to unintended members.

Notifications are copies outside ConferenceOS. Apply the destination's access
and retention rules to the data they contain.

## Operate continuing-education readiness

Use **Operations → CE readiness** when an event offers continuing education.

1. Review the program, attendance, provider/license, evidence, and certificate
   readiness sections.
2. Resolve each item through its authoritative event or operator workflow.
3. Verify attendance and eligibility before any certificate or credit outcome.
4. Keep a documented N/A case only when the event genuinely does not require
   that item.

ConferenceOS must not invent a license writer or claim a regulated credential
is complete merely to exercise a technical workflow.

## Handle compliance data requests

Authorized site operators can use `/organizer/compliance/data-requests` for
supported privacy requests. Erasure remains in progress while the service checks for
records added during the operation. It makes up to three write passes and marks
the request completed only after verification finds no remaining subject data.
If data continues to appear, the request is marked failed with the affected model
names. Resolve the source of those writes, then rerun the request; previously
erased records are safe to process again. Verification also checks registration
answers added after a registration was erased. Export, erasure, and watchdog
audit receipts retain their operator identity and process evidence. Plaintext copies
of the subject email in older receipts are replaced with the ledger’s keyed hash,
including addresses enclosed in quotes or braces or followed by an ellipsis,
and when an operator processes their own request.

Session signups are included when they match the verified account identity, even
if the signup uses a different email. Order exports include billing details only
when the billing email belongs to the requester. Order erasure clears only the
purchaser or billing fields whose email belongs to the requester; the other
party's identity and billing details remain intact. Erasure leaves another person's
group-seat invite email unchanged, even when the seat is under the requester's
registration. Volunteer waiver evidence requires manual review; eligibility is
checked again inside the write transaction before profiles or benefits change.

Group-seat exports include only seats whose invite email belongs to the
requester. A shared registration does not include another person's invitation
or claim token. If a registration transfers to another person before the
erasure transaction, its directory profile remains unchanged. If a CRM contact's
email changes to another person's before the transaction, its enrichment remains
unchanged. Parent ownership is rechecked before dependent records change. CFP submissions
must still match the requester's email or verified account before their IDs
can select dependent export records.

Privacy requests also match owned rows by a supplied phone after removing phone
formatting (at least five trimmed characters, as before). Verify that the supplied
phone belongs to the requester; short or shared numbers can match multiple rows.
This includes registrations, scholarships,
volunteer profiles and signups, broadcast recipients, communication preferences,
CRM contacts and vendors. Clerk-linked owned records are included even
when their stored email differs from the verified request email. Alternate
mailboxes receive distinct per-row erased aliases where unique keys require it.
Names and identifiers found in other rows never expand the request's identity set.

Completion checks every field that the erasure payload clears, including residual
biographies, scholarship details, and communication bodies on partially erased
rows. Requests become eligible for the watchdog after **more than 15 minutes**
without a progress write. The scan runs hourly on the hour: a request last
updated at 12:01 can remain PROCESSING until the 13:00 scan
(`src/inngest/data-subject-request-watchdog.ts:79` for eligibility and `:166`
for the schedule). A live run may
resume only while it still owns its PROCESSING claim. Once a watchdog or retry
retires the claim, that invocation stops before its next write and cannot complete.

Concurrent erasure confirmations for the same email are rejected while a live
request holds its subject claim. A retry retires requests stale by the same
15-minute rule as FAILED, records an audit receipt, and can then proceed.
Exports read ownership and dependent records from one database snapshot.
Erasure verification also reads primary rows, dependent answers, coverage, and
ledger rows from one RepeatableRead snapshot after each write pass. Completion
attests to that observation; new writes after the snapshot require a new erasure.
For a final deletion, keep subject-data ingestion paused through completion.
Legacy plaintext ledger rows are rediscovered each pass and sanitized even when
PROCESSING, without advancing their watchdog timestamp. A phone-owned registration
gets the requested subject's alias so email-only retries can find late answers.
Virtual registrations require their own matching email; a linked registration id
alone does not establish ownership.
Sponsor company records are excluded: the linked account may differ from the
embedded contact. This also defers requests made by the contact using their
exact email or phone; manual handling is tracked in #421.

**Deployment requirement for the erasure claim:** pause erasure and export entry points and
drain old-version invocations before rolling out this change. Older app versions
do not populate the claim column, so mixed-version concurrency is not protected.
Keep erasures and exports paused during any rollback to an older app version. The nullable
column preserves schema compatibility; it cannot enforce a claim on old code.

1. Verify the requester's identity through the operator's approved process.
2. Record request type, scope, receipt time, jurisdictional deadline, and owner.
3. Use the supported export, correction, restriction, or deletion workflow.
4. Review the result for event and identity scope before release or execution.
5. Record completion evidence without putting exported personal data into an
   issue, chat, screenshot, or public log.

Identity verification, legal deadlines, exceptions, and destructive production
operations remain owner/operator responsibilities. A UI action is not legal
advice.

## Configure site identity and organization settings

1. Open **Site settings** and review the current organization name, public
   identity, contact information, branding, and installation defaults.
2. Change only fields whose installation-wide consequence you understand.
3. Preview public identity and branding on a signed-out page.
4. Confirm that event-specific branding still belongs to the event rather than
   the site default.
5. If the page reports a pending schema requirement, stop and use the approved
   migration process instead of trying to work around it.

Site settings affect the installation, not only the event you most recently
opened. Secrets, domains, billing, and schema work retain their separate gates.

## Arrange the home page

1. Open **Site settings → Homepage order and visibility**.
2. To add a section, scroll to **Add a section**, enter a key (lowercase words
   joined by hyphens, for example `home-next-up`), choose a type, and select
   **Add section**. Save any unsaved order changes first, because adding a
   section reloads the list.
3. The new section appears hidden at the end of the list. Move it into place,
   select its visibility button so it shows **Visible**, and select **Save
   homepage order**.
4. For types with a configuration editor, edit the JSON and save it on that
   section.
5. Check the public home page signed out.

Adding a section never changes the public page by itself, because new
sections start hidden. A site admin with MCP access can do the same steps
through an agent; see [Running your conference with an AI agent](using-agents.md).

## Manage karma activities and achievement badges

1. Open **Site Admin → Karma activities** to review reusable activity types,
   points, visibility, and lifecycle state.
2. Create or edit an activity only when its user behavior and scoring outcome
   are clear.
3. Open **Achievement badges** to review badge criteria, imagery, and status.
4. Confirm that an activity or badge is active only when the corresponding
   product behavior exists.
5. Test with fictional or approved test data before exposing a new reward to
   real users.

Changing a catalog definition can affect incentives across events. Do not use a
badge or score to imply certification, entitlement, or regulated achievement.

## Review site hardening

1. Open **Site Admin → Site hardening**.
2. Read each control's current state, evidence, and recommended follow-up.
3. Separate application controls from provider, DNS, secret, or deployment
   work that must be completed elsewhere.
4. Resolve a finding through its authoritative configuration or code path.
5. Refresh the page and record the verified result without copying secret
   values into tickets or screenshots.

A green hardening summary is not a penetration test, legal conclusion, or
authorization to weaken a control for convenience.

## Manage site access and administration

Open `/organizer/admin` only as an authorized site admin.

1. Review system and integration status before changing access.
2. Grant event membership or narrow roles according to the person's job.
3. Prefer the `checkin` role for check-in-only staff and event-scoped access for
   organizers, reviewers, sponsors, and agents.
4. Remove temporary accounts, invitations, report links, and API keys when the
   work ends.
5. Recheck access from the affected role rather than relying only on the admin
   display.

Do not solve a missing feature by granting sitewide admin. Escalate the product
or configuration problem while preserving least privilege.

**Site Admin → Users & roles** lists everyone with site admin, event team, or
MCP access in one place, and is where you add, change, and remove that access.
See [Users and roles](./users-and-roles.md) for what each role allows.

## Inspect system identity

1. Open **Site Admin → System**.
2. Compare the displayed application version, commit, deployment identity, and
   runtime status with the environment you intended to inspect.
3. Use the links and copy controls only for non-secret identifiers.
4. If the version is unexpected, investigate the release record before making
   any configuration or schema change.

The System page is evidence about the running installation; it is not a release
button and does not authorize production promotion.

## Apply a controlled application update

1. Open **Site Admin → Updates** and read the installed and available revision.
2. Review the release notes, database compatibility, rollback path, and current
   event freeze window.
3. Obtain the required release and schema approvals before starting an update.
4. Run the supported update action once and keep the page open for its final
   result.
5. Verify the new version, health checks, public routes, and rollback readiness.

Never use Updates to bypass branch promotion, production migration, provider,
or owner gates. A failed or interrupted update requires the documented recovery
procedure rather than repeated clicks.

## Publish counsel-approved legal documents

1. Open **Legal documents** and select the intended sitewide document.
2. Confirm that the Markdown was approved for this installation by the
   appropriate owner or counsel.
3. Preview formatting and links without changing the meaning of the supplied
   text.
4. Publish only the approved version, then inspect its public route signed out.
5. Record the approval source and effective date outside the document body when
   required by the organization's process.

ConferenceOS templates are placeholders, not legal advice. Do not draft,
reinterpret, or silently publish customer-facing legal language through this
workflow.

## Use Demo Mode and test controls

Demo Mode presents fictional events and role-shaped interfaces without
requiring a real account. It covers event-scoped preview surfaces; site
administration and some sensitive event pages still require a real
administrator sign-in. The picker includes Organizer, Staff, Volunteer,
Sponsor, and Attendee previews. Speaker, Reviewer, and Promoter use the entry
points described in their role guides. The orange banner identifies the
session, and server guards reject mutations.

![ConferenceOS Demo Mode event and role picker](../../public/help/images/1.0/demo-mode-event-picker.jpg)

_Figure 2 — Demo Mode lets an evaluator choose a fictional event and role
without receiving live write access._

1. Start from the Demo Mode event/role picker.
2. Choose the role and event you want to understand.
3. Navigate the available event-scoped interface and note the read-only banner.
4. Do not interpret visible controls as proof the preview can mutate data.
5. Leave Demo Mode and sign in with an authorized account for real operations.

QA Mode and test controls are operator tools, not a workaround for production
permissions or provider configuration.

## Connect an AI agent safely

ConferenceOS exposes role-filtered MCP tools at `/api/mcp` and a versioned
organizer skills library under `plugins/conference-os-admin/`.

1. Turn on MCP access for the person in **Site Admin → Users & roles**, or
   create an event-scoped API key with only the required `mcp` scope.
2. Store the key in the approved client secret store; never paste it into chat,
   documentation, screenshots, or source control.
3. Connect the MCP client and inspect `tools/list` for that principal.
4. Start with read-only discovery and one event.
5. Dry-run any batch-capable workflow, review the proposed event, records, and
   count, then confirm only the intended write.
6. Revoke the key when the task or operator relationship ends. For a Claude or
   ChatGPT app sign-in, use **Revoke** or **Sign out everywhere** in
   **Site Admin → MCP access**; that page also sets how long new app sign-ins
   last (1–365 days, 365 by default).

See [Running your conference with an AI agent](./using-agents.md) for client
setup, roles, skills, design-contract use, and safety boundaries.

## Use reports for operational handoff

1. Choose a report that matches the handoff question.
2. Verify event, time range, fields, and data sensitivity.
3. Prefer an authenticated view for internal operators.
4. If a tokenized report is required, test it signed out and treat the URL as a
   bearer credential.
5. Include as-of time, filters, owner, and next action with the handoff.

Do not paste report tokens or attendee exports into public project tasks or AI
prompts.

## Triage submitted bug reports

Signed-out visitors can submit a bug or a feedback note from the public site.
Those rows have no Clerk id. Name and email are optional and are collected
only so an organizer can follow up. Screenshot attachments stay limited to
signed-in and demo sessions. Publishing a report to GitHub stays a manual
triage action; anonymous reports are never published automatically.

The stored page address keeps the site and path, or the relative path. The
query string and fragment are removed when a report is captured, saved,
exported, or copied into a GitHub issue. That removal does not read the title,
description, or other free text, and it does not rewrite reports already in
the database. A screenshot link keeps its query string so an upload signature
still works. If a visitor closes the form after a failed attempt and opens it
again, the previous error is cleared and the text they typed stays.

1. Open **Bug reports** and filter by status, source, type, or page.
2. Read the report, page context, reporter details, and available screenshot
   without exposing personal data in a public issue.
3. Reproduce the behavior in the matching event and role when it is safe to do
   so.
4. Link or create a GitHub issue only when the report is actionable and does not
   contain secrets or private customer content.
5. Update the report status and preserve the link to the resulting work.

Marking a report resolved means the reported outcome was addressed or
deliberately dispositioned, not merely copied into another queue.

## Monitor site health

1. Open **Health** and confirm the environment and observation window.
2. Review aggregate status, top 404 paths, and outbound-link failures.
3. Open a failing route or destination only when doing so is safe and expected.
4. Distinguish a transient provider failure from a reproducible application or
   content defect.
5. Record a bounded follow-up with the route, time, environment, and evidence.
6. Refresh after remediation and confirm the observed failure no longer recurs.

Health signals are operational evidence, not permission to deploy, rotate
credentials, change DNS, or suppress a failing check.

## Close an event operationally

1. Reconcile registrations, attendance, provider imports, refunds, and support.
2. Complete sponsor, partner, vendor, volunteer, media, and speaker obligations.
3. Publish only approved recordings, slides, reviews, and recap content.
4. Finish or reassign open projects, CRM tasks, and support cases.
5. Revoke temporary roles, invitations, report links, API keys, and integrations.
6. Apply retention, deletion, accounting, and incident-review policy.
7. Move the event to the appropriate completed lifecycle state only after the
   public and operational consequences are understood.

## Troubleshoot operations and administration

- **A readiness item stays incomplete:** change the authoritative source record,
  then refresh; do not edit a summary to mask the problem.
- **A teammate cannot open a page:** verify event membership and exact
  permission before expanding access.
- **An integration says unavailable:** check operator configuration and event
  mapping without exposing secret values.
- **A notification went to the wrong channel:** disable the event mapping,
  assess exposure, correct it, and run a narrow test.
- **Demo Mode appears writable:** verify the banner and server result; visible
  controls can be part of the realistic preview while mutations fail closed.
- **An agent lacks a tool:** inspect `tools/list` and the principal's role; do
  not replace the key with site-admin access as a shortcut.
- **A data request is ambiguous:** pause destructive work and obtain identity,
  scope, legal, or owner clarification.


DSAR #409 index migrations each contain one `CREATE INDEX CONCURRENTLY IF NOT EXISTS`
statement. Prisma sends that single statement outside an implicit transaction;
normal `prisma migrate deploy` applies them. The nullable claim column has its own
migration before its concurrent unique index. This follows the single-statement
constraint documented in [the migration runbook](../runbooks/crm-kernel-p1-backfill.md#create-index-concurrently--finding-do-not-force).
Before rollout, rehearse on a production-sized copy and record index durations.
If a concurrent build fails, inspect `pg_index.indisvalid`; an invalid index must
be removed with `DROP INDEX CONCURRENTLY` before retrying (otherwise `IF NOT EXISTS`
would skip it). Resolve the failed migration as rolled back and rerun deploy.
These split files replace only the unmerged #409 migration layout; never rewrite
migration history already applied to a shared environment. Recreate disposable
lane databases from the full history when testing the revised layout.
