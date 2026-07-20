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
- Build the schedule under **Schedule**, assigning sessions to rooms and times.
- Keep the schedule in draft while it is incomplete. Public schedule pages show a coming-soon state until the schedule is published.
- Check the public schedule and speaker pages after publication.

## Registration and event day

- Registrations are managed inside the event workspace. Capacity and ticket availability must be checked before changing inventory.
- Stripe checkout is available only when valid Stripe configuration is present. Do not advertise live payments on an installation that still uses test or placeholder keys.
- Use **Check-in** for attendee lookup and QR scanning. The checked-in state is the attendance record used by attendance-dependent features.
- Use reports and exports only for the event you are operating, and handle attendee data according to your privacy and retention policy.

## Messaging and integrations

Email, SMS, AI, ESP, Slack, and webinar integrations are optional. Their controls may appear while the corresponding environment variables are unset; an unset integration must degrade safely instead of being presented as active.

## Before publishing

- Verify the event slug, timezone, dates, venue, ticket inventory, policies, and schedule state.
- Test a registration with the same payment mode you intend to use.
- Test protected organizer access and signed-out public access separately.
- Confirm that the deployment uses the intended database and not a shared production database.
