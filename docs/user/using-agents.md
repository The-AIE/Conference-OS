# Running your conference with an AI agent

ConferenceOS is an AI-native, agent-run conference operating system, built from the ground up to help event teams move faster and deliver better event experiences. An AI agent can connect to an event over an event-scoped API key and both answer operational questions in plain language and — when the key grants it — make administrative changes.

**What an agent may do is decided by the key's role, not by the server.** A key with no `mcpRole` is read-only. A key granted a writing role can call the write tools registered in the server's `tools/list`, which include changing CFP submission status (this emails the speaker). Treat an MCP key as you would an admin login. See [MCP roles and permissions](../MCP-RBAC.md) for the full role→capability matrix.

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

Use a dedicated, event-scoped API key with only the `mcp` scope, keep it out of source control, and revoke it when it is no longer needed. Grant a writing role only when the agent actually needs to change data — a key with no `mcpRole` is read-only, which is the safe default.

## Safety — what the agent cannot do

- **The key's role bounds the surface.** A read-only key exposes no write tools at all. If a requested mutation is not present in `tools/list`, the agent must say so and must not claim success.
- **Write tools have real-world effects.** Some of them send email to speakers. Review [MCP-RBAC.md](../MCP-RBAC.md) before issuing a key with a writing role.
- **Every MCP tool call is audit-logged.**
- **PII stays narrow.** Registration status is looked up one email at a time; do not expose it beyond the operator's legitimate need.
- **Revoke the key** through the deployment operator at any time to cut the agent off. Self-service key management is not yet in the console.
- The agent operates on your event **data**; it cannot change the platform's code, configuration, or deployment.

## Status

The MCP operations surface is still being completed in issue #102. Skills may describe guarded workflows for future writes, but they activate a mutation only when the connected server actually returns a matching write tool from `tools/list`.
