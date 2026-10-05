# Install the organizer skills library

These skills drive a **live ConferenceOS deployment** over MCP. You need:

1. A ConferenceOS instance URL  
2. An event-scoped API key with the `mcp` scope (and a write `mcpRole` if you
   want mutations), **or** a Clerk login with MCP admin access  
3. An MCP-capable agent (Claude Code, Cursor, or any MCP client)  
4. This skills folder installed where your agent loads `SKILL.md` files  

ConferenceOS, including these skills, is open source under the GNU Affero
General Public License v3.0 or later (AGPL-3.0-or-later).

## 1. Mint credentials (never paste keys into chat)

### Option A — Event-scoped API key (machines / automation)

A deployment operator (or a `cos_admin` principal with the `create_api_key`
tool) mints a key scoped to one event:

- Scopes: include `mcp`
- `mcpRole`: omit for read-only; `speaker_admin` for CFP; `event_admin` for
  schedule / event settings / FAQ
- Store the token **once** in your MCP client config only

### Option B — Clerk human (interactive)

1. Sign in to the organizer console.  
2. Open **Administration → MCP admin access** (`/organizer/admin/mcp-access`).  
3. Enable `mcpAdmin` for your user.  
4. Connect your agent with a Clerk session / OAuth JWT to `POST /api/mcp`.  

Clerk humans receive **content-only** event_admin tools. They **cannot** call
system tools (`create_event`, `list_all_events`, `create_api_key`). For
`cos-run-launch` create step, use a cos_admin API key or create the event in
the UI first.

Full matrix: `docs/MCP-RBAC.md` in the ConferenceOS repository.

## 2. Connect MCP

Add an HTTP MCP server to your client (Claude Code, Cursor, etc.):

```json
{
  "mcpServers": {
    "conference-os": {
      "type": "http",
      "url": "https://YOUR_DEPLOYMENT/api/mcp",
      "headers": { "Authorization": "Bearer cos_YOUR_TOKEN" }
    }
  }
}
```

Confirm with `tools/list` — you should see only the tools your role allows.

## 3. Install skills

### Claude Code plugin (from the private repo marketplace)

```
/plugin marketplace add The-AIE/conference-os
/plugin install conference-os-admin@conference-os
```

### Copy into a project (any agent that reads SKILL.md)

```bash
mkdir -p .claude/skills
cp -R path/to/conference-os-admin/skills/* .claude/skills/
```

Or unpack the download zip from conferenceos.io and copy its `skills/` tree.

## 4. First-run walkthrough (about ten minutes)

1. **Menu.** Ask: *Run cos-admin and show the organizer skills menu.*  
2. **Read check.** *Using cos-admin-event, show me the target event **Name**
   (id …) details.* Confirm the event id before anything else.  
3. **CFP dry-run (if you have speaker_admin).** *Run cos-run-cfp for event …
   Score open submissions with the default rubric. Stop after the decision
   table — do not write statuses yet.* Review the batch.  
4. **Confirm writes only when ready.** *Confirm the batch: accept these ids …,
   waitlist …, decline … with notify=true/false as we agreed.*  
5. **Schedule (event_admin).** *Run cos-run-schedule for event … Draft a grid
   from accepted talks. Dry-run only.*  

If a tool is missing from `tools/list`, the skill should draft a handoff — not
pretend the write succeeded.

## 5. Tuning without forking

| Skill | Edit these companions |
|-------|------------------------|
| cos-run-cfp | `rubric.md`, `decline-note-templates.md` |
| cos-run-schedule | `constraints.md` |
| cos-run-launch | `launch-checklist.md`, `seed-faq.md` |

## Safety

- Treat MCP keys like admin logins. Revoke when done.  
- Batch mutations always dry-run + confirm.  
- CFP accept/decline may email speakers.  
- Content-only: agents cannot deploy, migrate schema, or change billing via MCP.  
