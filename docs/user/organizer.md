# Organizer guide

ConferenceOS gives organizers one event-scoped workspace for event setup, tickets, the call for papers, schedules, registrations, messaging, sponsorship, and reports. Protected organizer pages require Clerk to be configured and your account to have the `admin` role.

## Start an event

1. Open `/organizer/events` and choose **New event**.
2. Enter the event name, slug, dates, timezone, and format.
3. Open the event workspace and complete **Settings** before sharing public links.
4. Configure ticket types under **Tickets** if the event accepts registrations.

Public event routes use `/events/<event-slug>`. Always test that URL in a signed-out browser before announcing it.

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
- Keep the schedule in draft while it is incomplete. Public schedule pages show a coming-soon state until the schedule is published.
- Check the public schedule and speaker pages after publication.

## Activity feed

Open **Activity** in the event workspace for a reverse-chronological feed of operational updates: registrations, webinar imports, media, sponsors, speakers (including asset/slides uploads), and CFP decisions. Use the category chips to hide streams you do not need; your hide preferences are stored for you as the signed-in organizer. Each row links to the related organizer record when one exists. The feed is paginated and reads existing DomainEvent rows (instrumentation is the separate unified write path).

## Registration and event day

- Registrations are managed inside the event workspace. Capacity and ticket availability must be checked before changing inventory.
- Ticket sale windows are optional. A missing start makes a ticket available as soon as event sales are open; a missing end leaves it available until another availability rule closes it.
- Stripe checkout is available only when valid Stripe configuration is present. Do not advertise live payments on an installation that still uses test or placeholder keys.
- Use **Check-in** for attendee lookup and QR scanning. The checked-in state is the attendance record used by attendance-dependent features.
- Use reports and exports only for the event you are operating, and handle attendee data according to your privacy and retention policy.

## Messaging and integrations

Email, SMS, AI, ESP, Slack, and webinar integrations are optional. Their controls may appear while the corresponding environment variables are unset; an unset integration must degrade safely instead of being presented as active.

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

## Shared reports

A tokenized report link grants access to the report without an organizer sign-in. Treat the URL like a bearer credential: share it only with the intended recipient, do not place it in public channels, and revoke or replace the link if it is exposed. The report remains scoped to the event that created it.

## Before publishing

- Verify the event slug, timezone, dates, venue, ticket inventory, policies, and schedule state.
- Test a registration with the same payment mode you intend to use.
- Test protected organizer access and signed-out public access separately.
- Confirm that the deployment uses the intended database and not a shared production database.

## Agents and the organizer skills library

You can operate much of the event from an MCP-capable agent (Claude Code,
Cursor, and similar) using the **organizer skills library** — workflow-shaped
`SKILL.md` files under `plugins/conference-os-admin/`. That library is separate
from in-app **promotion playbooks** (paid-ad asset packs).

- Enable human MCP access at **Administration → MCP admin access**
  (`/organizer/admin/mcp-access`), or use an event-scoped API key with the
  `mcp` scope. Never paste keys into chat.
- Lifecycle workflows: CFP decisions (`cos-run-cfp`), schedule build
  (`cos-run-schedule`), launch checklist (`cos-run-launch`). Batch writes
  dry-run and require your explicit confirm.
- Capability is whatever `tools/list` returns for your principal — see
  [using-agents.md](./using-agents.md) and [MCP-RBAC.md](../MCP-RBAC.md).
