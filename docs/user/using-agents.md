# Running your conference with an AI agent

ConferenceOS is the first AI-native, agent-run conference operating system, built from the ground up to help event teams move faster and deliver better event experiences. An AI agent can already connect to an event over an event-scoped API key and answer operational questions in plain language. Administrative writes are the next phase; until issue #102 lands, the production MCP server is read-only and must not be presented as having changed event data.

There are two places agents show up:

1. **You operating the platform** through an agent (this guide).
2. **Your attendees** getting answers from the built-in AI chat on your event site — no setup for them; you edit what it knows in the console (Settings → Knowledge Base).

## What the agent can do today

- Read event details and public schedule information.
- List published sessions, speakers, venue information, and sponsors.
- Search published FAQs.
- Check one registration's status by email when the event-scoped key is authorized.

Example prompts:

> "What time does the keynote start?"
> "List the confirmed speakers."
> "What accessibility and parking information is available for the venue?"
> "Is jordan@example.com registered?"
> "Which sponsors are listed for this event?"

## Setup (about five minutes)

1. **Have a ConferenceOS instance** and its URL (e.g. `https://your-conference.vercel.app`).
2. **Obtain the Event ID and an event-scoped API key** with the `mcp` scope from the deployment operator. Self-service key creation is not yet available in the organizer console. The key limits the agent to its configured event.
3. **Connect your agent to the instance.**
   - *Claude Code:* add this repository as a plugin marketplace, install **`conference-os-admin@conference-os`**, and add the HTTP MCP connection shown in the plugin README.
   - *Any MCP-capable client:* add an HTTP MCP server at `https://your-instance/api/mcp` with an `Authorization: Bearer <your key>` header. The plugin README has a copy-paste template.
4. **Start talking.** Run **`/conference-os-admin:cos-admin`** for the menu, or just tell the agent what you need and let it select the matching skill.

## Scope — give the agent the least it needs

Use a dedicated, event-scoped API key with only the `mcp` scope, keep it out of source control, and revoke it when it is no longer needed. Role-filtered MCP capabilities are planned in issue #102; they are not part of the current server contract.

## Safety — what the agent cannot do

- **The current MCP surface is read-only.** If a requested mutation is not present in `tools/list`, the agent must say so and must not claim success.
- **Every MCP tool call is audit-logged.**
- **PII stays narrow.** Registration status is looked up one email at a time; do not expose it beyond the operator's legitimate need.
- **Revoke the key** through the deployment operator at any time to cut the agent off. Self-service key management is not yet in the console.
- The agent operates on your event **data**; it cannot change the platform's code, configuration, or deployment.

## Status

The MCP operations surface is still being completed in issue #102. Skills may describe guarded workflows for future writes, but they activate a mutation only when the connected server actually returns a matching write tool from `tools/list`.
