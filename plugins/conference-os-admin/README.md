# conference-os-admin — organizer skills library

Operate a running [ConferenceOS](https://conferenceos.io) event through its MCP
server using workflow-shaped `SKILL.md` files. ConferenceOS is an AI-native,
agent-run conference operating system: authorized agents work under event scope,
role permissions, confirmation points, and audit logging. This plugin is the
**organizer skills library** (agent-facing `SKILL.md` workflows). It is distinct
from in-app **promotion playbooks** (`src/lib/promotions/skills/`), which
generate paid-ad asset packs.

ConferenceOS is open source under the GNU Affero General Public License v3.0
or later (AGPL-3.0-or-later). These skills ship under the same license.

## Who it's for

Organizers and operators (and their agents). To change **code** (features,
fixes, schema, deploys), follow the repository's
[`AGENTS.md`](../../AGENTS.md) instead.

## Install (Claude Code plugin)

```
/plugin marketplace add The-AIE/conference-os
/plugin install conference-os-admin@conference-os
```

Run `/conference-os-admin:cos-admin` for the operations menu. Claude can also
invoke a matching skill from a natural-language request.

### Standalone bundle (no repo clone)

Copy this plugin directory (or the download zip from
[conferenceos.io/organizer-skills](https://conferenceos.io/organizer-skills))
into your agent's skills path (for example `.claude/skills/` or
`.cursor/skills/`). See [INSTALL.md](./INSTALL.md) for minting a scoped key,
connecting MCP, and a first-run walkthrough.

Pack a zip from a checkout:

```bash
node scripts/pack-organizer-skills.mjs
# → dist/conferenceos-organizer-skills.zip
```

## Connect the MCP server

This plugin installs **skills only**. It does not bundle a live MCP connection
because each deployment has its own URL and secret. Connect the ConferenceOS MCP
server once; skills discover tools via `tools/list` (role-filtered per
[`docs/MCP-RBAC.md`](../../docs/MCP-RBAC.md)).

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

Use an event-scoped API key with the `mcp` scope (and the `mcpRole` your
workflow needs), **or** a Clerk human with `mcpAdmin` at
`/organizer/admin/mcp-access`. **Never paste API keys into chat.** Store them
only in the MCP client config. Every tool call is audit-logged.

## Skills

### Lifecycle workflows (primary)

| Skill | What it does | Gate |
|---|---|---|
| `cos-run-cfp` | CFP triage → rubric scores → `set_cfp_status` | Explicit confirm on full batch |
| `cos-run-schedule` | Accepted talks → conflict-checked grid → session writes | Dry-run diff of every create/update |
| `cos-run-launch` | New event → settings → seed FAQ → pre-publish checklist | `create_event` is cos_admin API-key only |

### Entity skills (ad-hoc)

| Skill | What it does |
|---|---|
| `cos-admin` | Operations menu / router |
| `cos-admin-event` | Event/venue reads; guarded settings writes when exposed |
| `cos-admin-program` | Sessions/speakers/CFP; program writes when exposed |
| `cos-admin-sponsors` | Sponsors/tiers; sponsor writes when exposed |
| `cos-admin-attendees` | Registration status; attendee writes when exposed |
| `cos-admin-messaging` | Consent-safe broadcast plans; send only when exposed |
| `cos-admin-reports` | Daily brief for overdue tasks and support cases, plus other available reports |

## Capability discovery (do not hardcode tools)

Skills **must** call `tools/list` and treat the result as truth. The server
filters tools by principal role:

| Tier | Examples (when returned) |
|---|---|
| Read (any principal) | `get_event_info`, `list_sessions`, `list_speakers`, `get_registration_status`, `search_faq`, `get_venue_info`, `list_sponsors`, `list_saved_segments`, `evaluate_saved_segment` |
| CRM (event_admin+) | `crm_search_contacts`, `crm_get_contact_history`, `crm_list_pipeline`, `crm_get_subject`, `crm_list_support_cases`, `crm_unrenewed_sponsors`; writes (dry-run default): `crm_add_note`, `crm_create_task`, `crm_set_pipeline_stage`, `crm_add_tag` |
| `speaker_admin` | `update_speaker`, `create_speaker`, `unlink_speaker_from_session`, `list_cfp_submissions`, `set_cfp_status` |
| `event_admin` | `update_event`, `create_session`, `update_session`, `upsert_faq` |
| `cos_admin` (API keys only) | `list_all_events`, `create_event`, `create_api_key` |

When a write tool is absent, skills **draft the change and hand it to a human**
— they never invent a successful mutation.

## Guardrails

- Batch mutations: dry-run diff + explicit confirmation.
- Rubrics, checklists, and constraint weights live in editable companion files
  next to each workflow skill.
- Every skill names the target event explicitly before a write.
- Skills never instruct users to paste API keys into chat.
- Content-only MCP surface: no shell, deploy, secret, schema, billing, or
  user-role tools (see `MCP_TOOL_DENYLIST`).

## Tier-2 workflows (not in this release)

Speaker ops, sponsor fulfillment, comms calendar, showtime, wrap, and pacing
workflows need MCP write tools that are not shipped yet. Track those separately;
do not invent tools in skill text.
