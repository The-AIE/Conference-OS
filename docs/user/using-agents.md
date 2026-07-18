# Running your conference with an AI agent

ConferenceOS is agent-native: you can operate your event by *talking to an AI agent* (like Claude) instead of only clicking through the organizer console. The agent connects to your event over a secure, role-limited link, and every change it makes is written to your audit log. This is the fastest way to do the repetitive day-of and week-of work — check-ins, broadcasts, reports, roster edits — in plain language.

There are two places agents show up:

1. **You operating the platform** through an agent (this guide).
2. **Your attendees** getting answers from the built-in AI chat on your event site — no setup for them; you edit what it knows in the console (Settings → Knowledge Base).

## What you can ask the agent to do

- **Event:** update dates, venue, branding, policies, feature flags; publish the event.
- **Program:** add or edit speakers, sessions, and tracks; make CFP accept/reject decisions.
- **Sponsors:** manage tiers, booths, add-ons, and benefit fulfillment.
- **Attendees:** check people in, approve scholarships, create discount codes, assign group seats, pull the attendee list.
- **Broadcasts:** send email or SMS to a segment (a ticket class, only checked-in people, etc.) or to individuals.
- **Reports:** headcount, attendance, sponsor and vendor rosters, revenue — exported to CSV.

Example prompts:

> "How many people are registered versus checked in?"
> "Check in the walk-ins at the door."
> "Text everyone who's checked in that the keynote moved to Hall B."
> "Add Jane Doe as a speaker with her talk in the AI track."
> "Which sponsors still owe payment?"
> "Export the vendor roster as a CSV."

## Setup (about five minutes)

1. **Have a ConferenceOS instance** and its URL (e.g. `https://your-conference.vercel.app`).
2. **Create an API key** in the organizer console → **API Keys**. Pick the role that matches what you want the agent to do (see roles below) — the key is what limits the agent.
3. **Connect your agent to the instance.**
   - *Claude desktop / Cowork:* install the **`conference-os-admin`** plugin, then set `CONFERENCE_OS_URL` (your instance URL) and `CONFERENCE_OS_API_KEY` (the key from step 2).
   - *Any MCP-capable client:* add an HTTP MCP server at `https://your-instance/api/mcp` with an `Authorization: Bearer <your key>` header. The plugin README has a copy-paste template.
4. **Start talking.** Ask the agent to run **`cos-admin`** for the menu of what it can do, or just tell it what you need.

## Roles — give the agent the least it needs

The API key's role scopes everything the agent can touch (cumulative):

| Role | Can do |
|---|---|
| read-only | View data, run reports |
| speaker_admin | + speakers, sessions, tracks |
| event_admin | + attendees, check-in, sponsors, broadcasts, money |
| cos_admin | Everything |

Use a read-only key for reporting help; only hand out `event_admin`/`cos_admin` for someone (or an agent) actually running operations.

## Safety — what the agent cannot do

- **Consent is enforced by the system, not the agent.** SMS only reaches attendees who opted in and gave a phone number; attendee data respects each person's privacy settings. The agent can't override these.
- **Every write is audit-logged** — who, what, when.
- **Sensitive actions confirm first** — sending a broadcast, comping a ticket, changing money, or publishing prompt a check before they run.
- **Revoke the key** in the console at any time to cut the agent off instantly.
- The agent operates on your event **data**; it cannot change the platform's code, configuration, or deployment.

## Status

The MCP operations surface is still being completed. Until your instance exposes the write tool for a given action, the agent can read and plan it but may not be able to commit the change yet. Reads (reports, rosters, counts) work first; writes light up as the server is updated.
