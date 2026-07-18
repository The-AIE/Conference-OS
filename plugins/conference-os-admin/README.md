# conference-os-admin

Operate a running [ConferenceOS](https://github.com/mrhinkle/conference-os) event through its MCP server. ConferenceOS is the first AI-native, agent-run conference operating system, built from the ground up to help event teams move faster and deliver better event experiences. This plugin is its operator-facing agent layer; it never changes application code or deployments.

## Who it's for

Organizers and operators (and their agents). To change **code** (features, fixes, schema, deploys), use the `conference-os-dev` plugin instead.

## Install

```
/plugin marketplace add mrhinkle/conference-os
/plugin install conference-os-admin@conference-os
```

Run `/conference-os-admin:cos-admin` any time for the operations menu. Claude can also invoke a matching skill automatically from a natural-language request.

## Connect the MCP server

This plugin installs **skills only**. It does not bundle a live MCP connection because each installation has its own URL and secret API key. Connect the ConferenceOS MCP server once, then the admin skills will discover the tools that instance actually exposes.

The snippet below is the template. Add a server to your MCP config (or your desktop app's connector settings) pointing at the target instance:

```json
{
  "mcpServers": {
    "conference-os": {
      "type": "http",
      "url": "https://your-conference.vercel.app/api/mcp",
      "headers": { "Authorization": "Bearer YOUR_API_KEY" }
    }
  }
}
```

Fill in the instance URL and an event-scoped ConferenceOS API key that includes the `mcp` scope. Keep the key out of source control. Current tools accept the target Event ID, so obtain that ID with the key. Self-service API-key creation is not yet present in the organizer console; a deployment operator must provision these values until that UI lands. The current server records every MCP tool call in `AuditLog`.

## Skills

| Skill | What it does |
|---|---|
| `cos-admin` | Operations menu / router |
| `cos-admin-event` | Read event/venue now; guarded settings writes when exposed |
| `cos-admin-program` | List published sessions/speakers now; program writes when exposed |
| `cos-admin-sponsors` | List sponsors/tiers now; sponsor writes when exposed |
| `cos-admin-attendees` | Check one registration now; attendee writes when exposed |
| `cos-admin-messaging` | Plan consent-safe broadcasts; send only through an exposed tool |
| `cos-admin-reports` | Summarize current reads; broader reports/exports when exposed |

## Current server status

As of this plugin release, `tools/list` exposes seven event-scoped, read-only tools: event information, sessions, speakers, registration status, FAQ search, venue information, and sponsors. The write-capability and role-filtering work is tracked in [issue #102](https://github.com/mrhinkle/conference-os/issues/102). Until the connected instance exposes a matching write tool, an admin skill must explain the limitation and may help plan the change, but must not claim that it changed data.

## Guardrails baked in

The skills inspect `tools/list` before acting, never invent a successful write, require an explicit event target, minimize PII, preserve consent, and confirm money or public-facing actions before any future mutation.
