# Conference OS — MCP Server & Role-Based Access Control

The MCP endpoint lets AI agents (Claude, Cursor, custom agents) talk to a
Conference OS deployment over JSON-RPC. Every call is authenticated with a
Bearer API key, and every key carries a **role** that decides what it can do.

- Endpoint: `POST /api/mcp`
- Auth: `Authorization: Bearer <token>` — the key must include the `mcp` scope
- Protocol: JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`)
- Every call is rate-limited (60/min per key) and written to the `AuditLog`

## Roles (ACL tiers)

Roles are cumulative — each higher tier can do everything the tier below it can.

| Role | `mcpRole` value | Can do |
|---|---|---|
| Read-only | *(none / null)* | Read event, schedule, speakers, venue, sponsors, FAQ, registration status. This is the existing public MCP behavior. |
| **Speaker Administrator** | `speaker_admin` | All reads, plus **change and update speakers**: `update_speaker`, and manage the CFP pipeline (`list_cfp_submissions`, `set_cfp_status`). |
| **Event Administrator** | `event_admin` | Everything a Speaker Admin can do, plus **update anything in an event**: `update_event`, `create_session`, `update_session`, `upsert_faq`. |
| **Conference OS Administrator** | `cos_admin` | Everything, across **every** event, plus system operations: `list_all_events`, `create_event`, `create_api_key`. |

`tools/list` only advertises the tools the calling key's role is allowed to
call, so an agent never sees a tool it can't use.

## Event scoping

Scoping is enforced by `ApiKey.eventId`, independent of role:

- **Event-scoped key** (`eventId` set): may only touch that one event. If a
  tool call names a different `eventId`, or addresses a session/CFP/FAQ that
  belongs to another event, it is rejected. `speaker_admin` and `event_admin`
  keys **must** be scoped to an event.
- **System-wide key** (`eventId` null): may act across events. Only
  `cos_admin` keys should be minted this way. For speaker/event-tier tools, a
  system-wide key must pass an explicit `eventId`.

When an event-scoped key omits `eventId`, it is inherited from the key.

## Tools by tier

**Read (any key):** `get_event_info`, `list_sessions`, `list_speakers`,
`get_registration_status`, `search_faq`, `get_venue_info`, `list_sponsors`,
`list_saved_segments`, `evaluate_saved_segment`.

**Speaker Admin:** `update_speaker` (by `sessionId`), `list_cfp_submissions`,
`set_cfp_status`.

**Event Admin:** `update_event`, `create_session`, `update_session`,
`upsert_faq`.

**Conference OS Admin:** `list_all_events`, `create_event`, `create_api_key`.

## Minting keys

The `create_api_key` MCP tool (callable only by a `cos_admin` key) and the
shared `mintApiKey()` helper in `src/lib/api-keys.ts` mint role-scoped keys.

```json
{ "name": "ATA 2026 schedule bot", "mcpRole": "event_admin", "eventId": "evt_..." }
```

Both return the token **once**. Only its bcrypt hash is stored; it cannot be
retrieved again. `scopes` defaults to a sensible bundle per role
(`DEFAULT_SCOPES_FOR_ROLE` in `src/lib/mcp-acl.ts`) but can be overridden;
`expiresInDays` is optional.

## Example: accept a speaker (Speaker Admin key)

```bash
curl -s https://<deployment>/api/mcp \
  -H "Authorization: Bearer cos_xxx" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc":"2.0","id":1,"method":"tools/call",
    "params":{"name":"set_cfp_status","arguments":{"submissionId":"cfp_...","status":"ACCEPTED"}}
  }'
```

## Auditing

Every write records an `AuditLog` row (`actorType: API_KEY`, `actorId`: the key
id, before/after or patch diff). Reads record a lighter `MCP_TOOL_CALL` row.
This is the trail for "who changed this speaker / session / event, and when."

## Content-only scope (non-goal)

MCP tools are Prisma-backed content mutations only. The denylist in
`src/lib/mcp-acl.ts` (`MCP_TOOL_DENYLIST`) blocks shell/file/deploy/secret/
schema/user-role tools even if someone registers a handler. OAuth/Clerk
human-auth for MCP is tracked separately (B17 / issue #59) and builds on this
API-key RBAC spine.

## Relationship to Clerk authorize()

`src/lib/authz.ts` (`authorize()` / `PERMISSION_MATRIX`) is the **human
session** RBAC spine for Clerk `UserRole`. MCP uses **API-key** roles
(`ApiKey.mcpRole`) via this document's ACL. They are complementary: humans in
the organizer UI go through Clerk; agents and automation go through API keys.

## Notes

- Adding the `mcpRole` column is additive on `ApiKey` (nullable String).
- Existing keys have `mcpRole = null` and remain read-only. Nothing breaks.
- Source of truth for tool registry: `src/lib/mcp-server.ts` (`MCP_TOOLS`).
- Source of truth for role enforcement: `src/lib/mcp-acl.ts`.
