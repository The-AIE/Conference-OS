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
supported privacy requests.

1. Verify the requester's identity through the operator's approved process.
2. Record request type, scope, receipt time, jurisdictional deadline, and owner.
3. Use the supported export, correction, restriction, or deletion workflow.
4. Review the result for event and identity scope before release or execution.
5. Record completion evidence without putting exported personal data into an
   issue, chat, screenshot, or public log.

Identity verification, legal deadlines, exceptions, and destructive production
operations remain owner/operator responsibilities. A UI action is not legal
advice.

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

## Use Demo Mode and test controls

Demo Mode presents fictional events and role-shaped interfaces without
requiring a real account. The orange banner identifies the session, and server
guards reject mutations.

![ConferenceOS Demo Mode event and role picker](../../public/help/images/1.0/demo-mode-event-picker.jpg)

_Figure 2 — Demo Mode lets an evaluator choose a fictional event and role
without receiving live write access._

1. Start from the Demo Mode event/role picker.
2. Choose the role and event you want to understand.
3. Navigate the real interface and note the read-only banner.
4. Do not interpret visible controls as proof the preview can mutate data.
5. Leave Demo Mode and sign in with an authorized account for real operations.

QA Mode and test controls are operator tools, not a workaround for production
permissions or provider configuration.

## Connect an AI agent safely

ConferenceOS exposes role-filtered MCP tools at `/api/mcp` and a versioned
organizer skills library under `plugins/conference-os-admin/`.

1. Open **Administration → MCP admin access** or create an event-scoped API key
   with only the required `mcp` scope.
2. Store the key in the approved client secret store; never paste it into chat,
   documentation, screenshots, or source control.
3. Connect the MCP client and inspect `tools/list` for that principal.
4. Start with read-only discovery and one event.
5. Dry-run any batch-capable workflow, review the proposed event, records, and
   count, then confirm only the intended write.
6. Revoke the key when the task or operator relationship ends.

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
