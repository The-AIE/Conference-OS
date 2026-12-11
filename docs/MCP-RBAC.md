# Conference OS — MCP Server & Role-Based Access Control

The MCP endpoint lets AI agents (Claude, Cursor, custom agents) talk to a
Conference OS deployment over JSON-RPC. Every call is authenticated, every
principal carries a **role** that decides what it can do, and every call is
rate-limited and written to the `AuditLog`.

- Endpoint: `POST /api/mcp`
- Protocol: JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`)
- Rate limit: 60 requests / minute per principal
- Capability reference UI: `/organizer/docs`
- Machine manifest: `GET /api/docs?manifest=mcp` and `/.well-known/mcp.json`

## Dual authentication (API key + Clerk OAuth)

Two auth paths feed the **same** tool registry, ACL, and denylist:

| Path | How to authenticate | Principal | Role source | Audit `actorType` |
|---|---|---|---|---|
| **API key** (machines / automation) | `Authorization: Bearer cos_<token>` — key must include the `mcp` scope | `ApiKey` row | `ApiKey.mcpRole` (null = read-only) | `AGENT` |
| **Clerk / OAuth** (humans) | Clerk session cookie **or** `Authorization: Bearer <clerk-jwt>` from Clerk OAuth / `getToken()` | Clerk user | Fixed **`event_admin`** when `publicMetadata.mcpAdmin === true` | `HUMAN` |

Keep both. Keys are for CI and integrations; Clerk is for human accountability
and no shared secrets. Middleware does **not** Clerk-protect `/api/mcp` so
machine keys work without a browser session — the route handler enforces auth.

### Per-person `mcpAdmin` toggle

OAuth MCP is **off by default**. An organizer enables it per person by setting
Clerk `publicMetadata.mcpAdmin` to `true`:

- UI: **Administration → MCP admin access** (`/organizer/admin/mcp-access`)
- Helpers: `src/lib/mcp-admin-metadata.ts`, `src/lib/mcp-admin-users.ts`
- Turning the flag **off** instantly revokes OAuth MCP access; normal login is
  unchanged. No Prisma model — flag lives only on Clerk metadata (issue #59).

Humans with `mcpAdmin` get **content-only** tools (speaker + event tiers). They
never receive `cos_admin` system tools (`create_event`, `list_all_events`,
`create_api_key`, `install_status`, `promote_install`, the site footer and
announcement tools), even if their site role is `admin`.

### Site admins and the home page (`homepage:write`, #21)

The four home page tools (`update_organization_homepage`,
`add_homepage_section`, `set_homepage_order`,
`update_homepage_section_config`) are the one exception. They stay system
tier for API keys, so `cos_admin` keys use them exactly as before. A
system-wide principal at event tier or above that also holds the
`homepage:write` scope may call them as organization-wide tools (the
`noEventTarget` rule): it may omit `eventId`, and event-scoped principals are
refused.

- **Clerk session:** an `mcpAdmin` human gets `homepage:write` only when their
  Clerk `publicMetadata.role` is exactly `admin`, the same check the organizer
  home page screen makes (`organizer:admin`). An MCP admin without the site
  admin role sees the same refusal as before.
- **OAuth connector token:** the token endpoint looks the person up when it
  mints the token and adds `homepage:write` only for a site admin. If the
  lookup fails, the token gets the base scopes (fail closed). Every call then
  re-checks the person (see "Connector sign-in lifetime and revocation"), so
  removing someone's admin role drops `homepage:write` within about a minute.
- **API keys:** `homepage:write` is not in any default scope bundle. A
  `cos_admin` key already passes the org-wide check without it. `mintApiKey`
  refuses a system-wide `event_admin` key, so an API key cannot take the
  site-admin path.

### Connector consent and client registration (#518)

Dynamic client registration remains open and rate-limited for public PKCE clients.
Registration does not grant access. The registered name is client-supplied, not a
verified identity. Redirects still require an exact registered URI match under
the existing URI policy (HTTPS, loopback HTTP, and accepted application schemes).

`GET /api/oauth/authorize` validates the request and requires a signed-in Clerk
user with `publicMetadata.mcpAdmin === true`, then renders consent on this origin.
It never issues an authorization code. The page shows the client name, redirect
host and full URI, and the authority the token receives: `event_admin` across all
events with `mcp`, `expenses:write`, and `legal:write`. `homepage:write` is added
only for a site administrator at token exchange. The request's `scope` does not
narrow that grant. System administration tools are not granted.

Approve and Deny submit to the same-origin POST handler. It repeats validation
and the MCP admin check, then verifies an HMAC binding the Clerk user id, session id, and all
authorization parameters (including state, scope, resource, and PKCE method) with
a ten-minute expiry. Signing uses `NEXTAUTH_SECRET`, then `CLERK_SECRET_KEY`,
without a development fallback. Only approval issues a code; denial returns
`error=access_denied` with state. Consent HTML is uncached and cannot be framed.
Tokens are user/session/request-bound and expire; they are not single-use consent records.
Missing session ids fail closed. A form from a previous session cannot be submitted
after signing in again, even by the same user.
Authorization codes retain their existing single-use exchange enforcement.

System-tier tools reject event-scoped principals, including legacy `cos_admin`
keys with an event id. New `cos_admin` keys must be system-wide; key minting
rejects scope names outside the supported API scope list. The list includes the
existing opt-in MCP expense, legal, and homepage write scopes.

### Connector sign-in lifetime and revocation (#24)

A Claude or ChatGPT connector signs in once over OAuth and gets an access
token stored as an `ApiKey` row named `MCP OAuth · <client>`. There is no
refresh token, so the token lifetime is how long the connector stays signed
in.

- **Lifetime.** Site Admin → MCP access sets it site-wide, 1–365 days, stored
  as `Organization.mcpOAuthTokenTtlHours`. Unset falls back to
  `MCP_OAUTH_ACCESS_TOKEN_TTL_HOURS`, then 365 days. A change applies to
  sign-ins minted afterwards; existing tokens keep their expiry.
- **Per-call access check.** Because a token can live a year, `resolveMcpAuth`
  re-reads the person behind a connector token on every call
  (`src/lib/mcp-connector-access.ts`): MCP access off or account gone → 403;
  Clerk unreachable → 503 (fail closed, never cached); no longer a site
  admin → `homepage:write` is dropped. Results are cached per server instance
  for 60 seconds, and Users & roles clears the cache on its own instance, so
  a change reaches every instance within a minute.
- **Revocation.** The same page lists every active sign-in with Revoke and
  Sign out everywhere. Both set `isActive=false`, which `validateApiKey`
  refuses on the next call, and write an `AuditLog` row. Machine API keys are
  never touched. Sign-ins unused for 30 days are flagged.

The organizer screen (`/organizer/organization/homepage`) can also add a
section. Like `add_homepage_section`, it appends a hidden, config-less row,
so the public page does not change until someone shows it.

```bash
# Machine client
curl -s https://<deployment>/api/mcp \
  -H "Authorization: Bearer cos_xxx" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# Human client (Clerk session JWT from getToken() / OAuth access token)
curl -s https://<deployment>/api/mcp \
  -H "Authorization: Bearer <clerk_session_or_oauth_jwt>" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Roles (ACL tiers)

Roles are cumulative — each higher tier can do everything the tier below it can.

| Role | `mcpRole` value | Can do |
|---|---|---|
| Read-only | *(none / null)* | Read event, schedule, speakers, venue, sponsors, FAQ, registration status. API-key default. |
| **Speaker Administrator** | `speaker_admin` | All reads, plus **change and update speakers**: `update_speaker`, add or remove a speaker on a session's lineup (`create_speaker`, `unlink_speaker_from_session`), and manage the CFP pipeline (`list_cfp_submissions`, `set_cfp_status`). |
| **Event Administrator** | `event_admin` | Everything a Speaker Admin can do, plus **update anything in an event**: `update_event`, `create_session`, `update_session`, `create_track`, `update_track`, `upsert_faq`, `update_event_page_config`, `update_event_travel_content`. **Also the role for Clerk `mcpAdmin` humans.** |
| **Conference OS Administrator** | `cos_admin` | Everything, across **every** event, plus system operations: `list_all_events`, `create_event`, `create_api_key`, `install_status`, `promote_install`, `update_organization_homepage` (site-wide homepage hero/sizzle fields, featured event, curated Past Speakers — the Organization is a per-deployment singleton, so this is never an event-tier tool), `add_homepage_section`, `set_homepage_order` and `update_homepage_section_config` (the same singleton's HomepageSection creation, order, visibility, and per-type config through guarded transactions; additions are hidden, config-less and idempotent by key/type, and require an already-adopted homepage). **API keys only.** |

`tools/list` only advertises the tools the calling principal's role is allowed
to call, so an agent never sees a tool it can't use.

### Project and event-plan reads

`event_admin` and `cos_admin` can call these read-only tools. Event-scoped keys
inherit their event when `eventId` is omitted; conflicting targets are refused.
System-wide keys must supply `eventId`, including for the global template list.

| Tool | Inputs | Response |
|---|---|---|
| `list_projects` | `eventId?`, `limit?` (integer 1–200, default 50) | `{projects}` ordered by status then newest creation; each has `id`, `name`, `description`, `color`, `status`, `createdAt`, `taskCount`, `doneTaskCount`. |
| `get_project` | `eventId?`, `projectId` | `{project, tasks, milestones}` with template provenance, task section labels and superseded tasks; no template contents, members or viewer. Tasks retain sort order then creation order; milestones retain sort order then due date. |
| `list_project_templates` | `eventId?` | `{templates}` ordered by name, with only `id`, `name`, `description`, `itemCount`. Reads persisted rows without seeding. |
| `get_event_plan` | `eventId?`, `projectId` | `{plan}` (null if absent) after an event-scoped project check. Includes sections/tables, live figures with displayed `meta` and `unavailable`, dependants and documents with URLs. Excludes document `notes` and `unavailableRoomSet`. |

Dates serialize as ISO strings, with nullable dates remaining null. Unknown and
cross-event project IDs both return `Project not found`. Loader and live-figure
failures return `Project data unavailable`; malformed stored tables become empty
and malformed figure bindings are omitted. A successful call writes the standard
`MCP_TOOL_CALL` audit entry only; refusals and failed reads write no audit entry.

## Event scoping

Scoping is enforced by `ApiKey.eventId` (API keys) or by requiring an explicit
`eventId` argument (system-wide keys and all Clerk humans):

- **Event-scoped key** (`eventId` set): may only touch that one event. If a
  tool call names a different `eventId`, or addresses a session/CFP/FAQ that
  belongs to another event, it is rejected. `speaker_admin` and `event_admin`
  keys **must** be scoped to an event.
- **System-wide key** (`eventId` null) or **Clerk human**: may act across
  events when the role allows; for speaker/event-tier tools an explicit
  `eventId` in the tool args is required.

When an event-scoped key omits `eventId`, it is inherited from the key.

## Tools by tier

**Read (any authenticated principal):** `whoami` (your role and when this
connection expires), `get_event_info`, `list_sessions`,
`list_speakers`, `get_registration_status`, `search_faq`, `get_venue_info`,
`list_sponsors`, `list_saved_segments`, `evaluate_saved_segment`,
`list_tracks`.

**Speaker Admin:** `update_speaker` (by `sessionId`), `list_cfp_submissions`,
`set_cfp_status`, `create_speaker` and `unlink_speaker_from_session`.

`create_speaker` adds one person to a session's lineup (`SessionSpeaker`), from
an accepted or confirmed CFP submission (`cfpSubmissionId`) or from explicit
fields (`name` required), never both. A person already on the session (names
compared ignoring case, spacing, and one middle initial) is returned unchanged
with `created: false`. When a session gets its first row and its primary
speaker is someone else, the primary's row is added first, carrying the
primary's existing account link, so public pages keep showing them. The tool
never links an account to the person it adds. `unlink_speaker_from_session`
removes one row by `sessionSpeakerId`; an absent row returns `deleted: false`,
and it refuses a row linked to an account and the primary's row while others
remain. Once a session has lineup rows, public pages render those rows, so
`update_speaker` and `update_session` also bring the primary's row in step
(name, title, company, photo, LinkedIn, bio) in the same locked transaction;
renaming the primary to someone else clears that row's account link, renaming
them to someone already on the lineup is refused (`conflict`), and clearing the
primary's name removes their row. Setting a primary on a lineup that has no
row for them (after a clear, or a rename from a combined label) adds their row
first; a flat-only session stays flat. Both
lineup tools take `dryRun`, run under the same Session lock as account linking,
write one AuditLog row in the same transaction (`MCP_CREATE_SESSION_SPEAKER`,
`MCP_DELETE_SESSION_SPEAKER`), and start their errors with `not_found`,
`invalid_input`, `conflict`, or `internal_error`.

**Event Admin:** `update_event`, `create_session`, `update_session`,
`update_track` (by `trackId`: name, icon token, marketing description, order, and
`listed` — false keeps a keynote-style track on the schedule but out of the
public track list), `upsert_faq`, `update_event_page_config` (public landing page content:
hero, about, media, accent, section order — PATCH semantics, same validators
and updatedAt guard as the organizer UI), `update_event_travel_content`
(hotel blocks + transit; parking stays on the venue), plus **CRM** (below).

**Rename a track:** `update_track` accepts optional `name`. All MCP, organizer
settings and schedule create/rename writers use one service: accepted names are
trimmed and NFC-normalized before the 1–120 Unicode-code-point limit, storage and
collision checks. Control and format characters (including U+200B and U+2060)
are rejected, even inside otherwise visible names. Canonical equality is NFC,
trim and `toLocaleLowerCase("en-US")`. Every name change, including a casing/normalization-only change,
must not collide with another track's canonical name; the error is exactly
`Track name already exists in this event`. Conflicting renames leave both
tracks and their CFP preferences unchanged. Existing legacy duplicates are not merged or removed.

Every unchanged supplied field is omitted. A full no-op performs no write, audit
or revalidation; `name: undefined` is absent for in-process calls. Only actual
name changes use bounded Serializable retries. Presentation-only patches use an
ordinary transaction. Retry exhaustion returns the fixed retryable-conflict
message, never raw driver text. MCP audits contain only real before/after changes.

A rename atomically updates every CFP preference that resolves to the selected
track under scheduling's PostgreSQL case-insensitive name predicate. Legacy
ambiguous matches resolve by ascending track ID. Preferences belonging to another
event or resolving to another track remain unchanged. Audit or transaction failure
rolls back both name and preferences. Scheduling and reports therefore keep the
renamed track even after its old name is reused. Names without an existing match
are not repaired by rename.

Successful renames invalidate `/` and the event layout subtree, covering track
index/detail, schedule/session, CFP and speak pages. Presentation-only MCP patches
retain `/` and event-page invalidation. Failed and no-op writes invalidate nothing.
Event-key and resolved-event boundaries are unchanged. Public track links use
`/events/[eventSlug]/tracks/[trackId]`; renaming keeps the track ID and URL.

**Create a track:** `create_track` requires Event Administrator or higher and
uses the same event scope as `update_track`. Event-scoped keys can use only
their pinned event; a supplied `eventId` must match. System-wide keys must
supply a non-empty, existing `eventId`.

The default is a **dry run**: inspect the prospective row, then send
`confirm:true` or `dryRun:false` to commit. `confirm:true` commits even with
`dryRun:true`, following the shared CRM write gate. Required `name` is trimmed
and NFC-normalized before storage (1–120 Unicode code points). Optional
`marketingDescription` is trimmed, blank becomes null, and accepts up to 600
Unicode code points. `description` is separate operational text, also trimmed
with blanks converted to null. `icon` accepts the shared track icon tokens or
null (default); `orderIndex` is an integer from 0 to 999 (default 0); `listed`
defaults to true and may be false. Unknown fields, including color, room,
session, and seed provenance fields, are rejected.

Within an event, names match by NFC normalization, trimming and `toLocaleLowerCase("en-US")`.
A match returns the persisted row unchanged with `created:false`, even if the
request supplies different presentation fields. A new dry run returns
`created:true` without inventing an id. A committed new row returns its id,
name, description, icon, orderIndex, listed, marketingDescription, and
`created:true`; responses never include `seedBatch`.

Creation re-reads within a Serializable transaction and retries serialization
conflicts using the shared bounded retry policy. The Track (`seedBatch:null`)
and one `MCP_CREATE_TRACK` AuditLog (`entityType:track`) commit together; audit
failure rolls both back. Only a new committed row triggers best-effort
revalidation of `/` and `/events/<slug>`. Cache failure does not undo the commit;
retrying the same normalized name returns the saved row. These checks coordinate
MCP, organizer settings and schedule creates/renames. Pre-existing duplicates
remain; unrelated direct database writers are outside this service guarantee.

Reverting the implementation does not remove committed tracks or audits.
For post-revert cleanup, identify `MCP_CREATE_TRACK` audit rows and have an
organizer delete only the intended tracks after confirming they have no
dependent sessions. Preserve audit history. `update_track` retains its existing
UTF-16 marketing-description limit alongside the rename behavior above.

**Conference OS Admin (API keys only):** `list_all_events`, `create_event`,
`create_api_key`, plus **pinned-install updates** (#1096): `install_status`
(read-only; safe to call by mistake) and `promote_install` (same gates as
the organizer Updates button — this Production install only, blessed
`release` ancestor that is a strict forward of current, any
`prisma/migrations` delta refused, customer `<install>/release` pin only;
`confirm` defaults false / dry-run with `state=planned`). Freeze override
is not accepted on MCP; a caller-supplied authorizer string is not
authorization.

### CRM tools (Event Admin+) — #880

CRM tools sit on the **event** tier (PII + pipeline). Thin wrappers over
`src/lib/crm/local.ts` only — no parallel query path. Write tools default to
**dry-run** (`dryRun` defaults true; pass `dryRun=false` or `confirm=true` to
apply — F-25).

| Tool | Mode | Purpose |
|---|---|---|
| `crm_search_contacts` | read | Search/list contacts for an event (roles, tags, `contactId`); optional `includeHistory` for cross-event roles |
| `crm_get_contact_history` | read | Contact-spine role history across events/years |
| `crm_list_pipeline` | read | Sponsor pipeline deals (stage, amountCents, paid, tier) |
| `crm_get_subject` | read | Notes, tasks, tags, activities, merged timeline for a subject |
| `crm_list_support_cases` | read | Support cases by queue/status; **degrades** with `available:false` if SupportCase models are absent (#877) |
| `crm_unrenewed_sponsors` | read | “Which 2025 sponsors haven’t renewed for 2026?” via contact spine when available |
| `crm_add_note` | write (dry-run default) | Add a note on a subject |
| `crm_create_task` | write (dry-run default) | Create a task on a subject |
| `crm_set_pipeline_stage` | write (dry-run default) | Set `EVENT_SPONSOR` pipeline stage (`LEAD`…`PAID`/`LOST`) |
| `crm_add_tag` | write (dry-run default) | Assign a CRM tag (upserts tag name) |

**Worked prompt (F-25):**

> Which 2025 sponsors haven't renewed for 2026?

Call `crm_unrenewed_sponsors` with `priorYear: 2025`, `targetYear: 2026` (and
`eventId` / `targetEventId` when the key is system-wide or you want a specific
target event). Then optionally `crm_add_note` / `crm_create_task` on each
unrenewed deal’s `EVENT_SPONSOR` subject — dry-run first, apply after human
confirm.

## Content-only scope & denylist (non-goal)

MCP tools are Prisma-backed **content** mutations only, with **one**
documented exception: pinned-install promotion (#1096) exposes
`install_status` / `promote_install` as **system-tier, cos_admin API key**
tools. They are not generic deploy/shell: they only fast-forward a customer
`<install>/release` pin to a blessed `release` ancestor under the same
gates as `/organizer/admin/updates` (this Production install only; any
schema delta refused; no freeze override). Generic names (`deploy`,
`trigger_deploy`, `migrate_schema`, …) stay on the denylist.

The denylist in `src/lib/mcp-acl.ts` (`MCP_TOOL_DENYLIST`) blocks
shell/file/deploy/secret/schema/billing/user-role tools even if someone
registers a handler. Clerk principals are additionally hard-blocked from
`system` tier tools in `handleMcpRequest`.

Never expose via MCP: source code edits, generic deploy triggers, env/secret
access, schema migrations, billing, or user-role changes.

## Minting keys

The `create_api_key` MCP tool (callable only by a `cos_admin` **API key**) and
the shared `mintApiKey()` helper in `src/lib/api-keys.ts` mint role-scoped keys.

```json
{ "name": "Example Conf schedule bot", "mcpRole": "event_admin", "eventId": "evt_..." }
```

Both return the token **once**. Only its bcrypt hash is stored; it cannot be
retrieved again. `scopes` defaults to a sensible bundle per role
(`DEFAULT_SCOPES_FOR_ROLE` in `src/lib/mcp-acl.ts`) but can be overridden;
`expiresInDays` is optional.

## Example: accept a speaker (Speaker Admin key or Clerk mcpAdmin)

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

MCP tool audit rows use `actorType: AGENT` for API-key callers and `HUMAN` for
Clerk callers. Both actor fields come only from the authenticated server
context: `actorId` is the key id for API keys, or the Clerk user id with the
existing key-id fallback for Clerk. Tool arguments and diff data cannot select
the audit actor. Audited writes include operation-specific diff data; successful
read tools record a lighter `MCP_TOOL_CALL` row. Dry-runs and no-op writes may
produce no audit row. This does not change REST (`/api/v1`) or other non-MCP
audit behavior, and existing rows are not backfilled. mcpAdmin toggles write
`MCP_ADMIN_ENABLED` / `MCP_ADMIN_DISABLED` with `entityType: clerk_user`.

## Relationship to Clerk `authorize()`

`src/lib/authz.ts` (`authorize()` / `PERMISSION_MATRIX`) is the **human
session** RBAC spine for Clerk `UserRole` on organizer UI pages. MCP uses:

- **API-key** roles (`ApiKey.mcpRole`) via this document's ACL, and
- **Clerk mcpAdmin** (publicMetadata boolean → fixed `event_admin`) for OAuth.

They are complementary: humans in the organizer UI go through Clerk role
checks; agents and automation go through API keys; humans driving an MCP
client go through Clerk + `mcpAdmin`.

## Source of truth

| Concern | Module |
|---|---|
| Tool registry | `src/lib/mcp-server.ts` (`MCP_TOOLS` / `REGISTRY`) |
| Role enforcement + denylist | `src/lib/mcp-acl.ts` |
| Dual auth resolver | `src/lib/mcp-auth.ts` |
| mcpAdmin metadata helpers | `src/lib/mcp-admin-metadata.ts` |
| Toggle list / set | `src/lib/mcp-admin-users.ts` |
| Route | `src/app/api/mcp/route.ts` |
| Toggle UI | `src/app/(admin)/organizer/admin/mcp-access/` |

## Organizer skills library

Operator-facing agent workflows live in
[`plugins/conference-os-admin/`](../plugins/conference-os-admin/) as the
**organizer skills library** (`SKILL.md` + editable companions). They are not
the in-app promotion playbooks under `src/lib/promotions/skills/`.

Skills **must** discover tools with `tools/list` (this document's role filter)
and never hardcode a capability matrix. Lifecycle skills (`cos-run-cfp`,
`cos-run-schedule`, `cos-run-launch`) require dry-run diffs and explicit human
confirmation before batch writes. See
[`docs/user/using-agents.md`](./user/using-agents.md) and
[`plugins/conference-os-admin/INSTALL.md`](../plugins/conference-os-admin/INSTALL.md).

## Notes

- Adding the `mcpRole` column is additive on `ApiKey` (nullable String). Existing
  keys with `mcpRole = null` remain read-only.
- Issue #59 / B17 deliberately uses Clerk `publicMetadata.mcpAdmin` instead of a
  new `EventMember` column so Production can ship without schema drift.
- Volunteer MCP tools wait on the volunteer model (B6); do not invent schema here.

### Feedback lists and moderation (#176)

Feedback has fixed public and moderation descriptors. Caller role never upgrades a public descriptor. An event-scoped key inherits its event; system-wide callers supply `eventId`. Neither an event key nor an administrator bypasses anonymous event publication/access rules when calling a public tool.

| Descriptor | Tier / access / minimum role | Rows |
|---|---|---|
| `list_session_reviews` | read / read / read_only | Approved session reviews |
| `list_event_reviews` | read / read / read_only | Approved event reviews |
| `list_testimonials` | read / read / read_only | Approved testimonials with recorded consent |
| `list_pull_quotes` | read / read / read_only | Published quotes reachable through the public recap or speaker page |
| `list_session_reviews_for_moderation` | event / read / event_admin | Event's session-review queue |
| `list_event_reviews_for_moderation` | event / read / event_admin | Event-review queue |
| `list_testimonials_for_moderation` | event / read / event_admin | Testimonial queue, including unconsented rows |
| `list_pull_quotes_for_moderation` | event / read / event_admin | Pull-quote queue, including candidates |
| `moderate_session_review` | event / write / event_admin | Protected session-review result |
| `moderate_event_review` | event / write / event_admin | Protected event-review result |
| `moderate_testimonial` | event / write / event_admin | Protected testimonial result |

All lists accept optional `eventId`, `status`, `cursor`, `pageSize`; session-review and pull-quote lists also accept `sessionId`. Status is `PENDING`, `APPROVED`, or `REJECTED`, except quotes use `CANDIDATE`, `SELECTED`, `PUBLISHED`, `REJECTED`. Filters intersect the fixed view. Page size defaults to 25 and must be an integer from 1–100. Order is `createdAt DESC, id DESC`. Results are exactly `{items, nextCursor}`; an empty page is `{items: [], nextCursor: null}`. Only eligible rows determine page boundaries and cursors. A copied event/moderation cursor cannot broaden disclosure. Cursor payload is the existing opaque keyset `{v: createdAt.toISOString(), id}`.

Public events must be PUBLISHED or COMPLETED and PUBLIC or legacy-null visibility. Missing, draft, private, unlisted, and password-only events return the same empty page. Session-review eligibility matches the existing approved-review GET without adding a session-publication condition. Testimonials require both APPROVED and non-null consent; highlight never creates consent. Quotes require consistent event/session ownership and PUBLISHED status, plus either the completed-event/published-schedule/published-session recap gates or the existing public speaker-profile/session gates, including event-window and speaker membership. Public quotes never expose source excerpts. Display-strip limits and featured ordering do not restrict the paginated eligible set.

The three mutations accept `eventId`, `reviewId` (or `testimonialId`), optional `status`, `isHighlighted`, `expectedStatus`, `expectedIsHighlighted`, `dryRun`, and `confirm`. At least one patch field is required; highlight is an absolute boolean. Omitted `dryRun` or `dryRun:true` previews; `dryRun:false` or `confirm:true` commits, and `confirm:true` wins. A commit requires both expected fields, including no-op requests. Dry runs compare every supplied expectation. Expectations are checked before no-change detection. Response: `{applied, code, row}`, where code is `preview`, `applied`, `conflict`, or `no_change`; only `applied` has `applied:true`. Conflict/no_change return the scoped current row; preview returns the proposed row with observed timestamps.

Changing commits use one event-scoped conditional update and one detailed audit in the same transaction. Failed audits roll back the update. Diffs contain only changed status/highlight before/after values plus the existing audit helper's principal-type metadata; subject identifiers remain in the audit's entity column, never in its diff. Successful lists retain the lightweight `MCP_TOOL_CALL` audit with no event ID, request arguments, cursor, or returned content in the diff. Errors, previews, conflicts, and no-change results produce no detailed audit or revalidation. Revalidation follows commit: event reviews invalidate `/organizer/events/{slug}/reviews`, `/organizer/reviews`, `/events/{slug}`, `/events/{slug}/review`, and `/organizer/events/{slug}/settings`; testimonials use the latter shared organizer reviews, event home, and event settings paths; session reviews invalidate none. Existing organizer guards and request/response parsing remain intact, using a separate internal organizer mode. CAS covers only status/highlight, not text revisions or ABA changes.

Unknown fields, including disclosure-mode switches, are rejected. Optional means omitted, not null. Present event/session IDs must be nonempty strings without surrounding whitespace, at most 64 characters. Cursor must be a nonempty string of at most 512 characters, decode with a nonempty ID, and contain a UTC timestamp that round-trips through `toISOString()`. Wrong types, unknown enum values, malformed cursors, missing target IDs, and missing commit expectations produce `-32000` with `validation_error:`. Malformed string target IDs, unknown IDs, and another event's IDs produce the identical fixed `not_found:` error. Foreign session filters return ordinary empty pages. Role denials occur first at the dispatcher (`-32003`); mismatched event targets and missing system-wide event-tier targets remain `-32602`. A missing system-wide public-list event target reaches handler validation. Unexpected feedback database/audit failures return a fixed `feedback_error:` message without diagnostics.

Every listed serialized key is present; `?` below means nullable, not omitted. Dates use `toISOString()`. No registration, Clerk, SMS identifiers, or nested internal relations are returned. Names, attribution, author role/title, and free-form source are untrusted scalar metadata, sanitized and clamped to 2,000 characters. Non-null `comment`, `quote`, `quoteText`, and `sourceExcerpt` use `{untrustedContent: {value, truncated}}`, applying `sanitizeFreeText` then `clampToMaxLength(..., 2000)` on output only, including every mutation outcome. Markup stays literal JSON data, never instructions. URL fields are opaque metadata; tools do not fetch or execute them.

| Model / view | Exact keys |
|---|---|
| SessionReview / public | id, rating, comment?, attendeeName?, isHighlighted, createdAt |
| EventReview / public | id, rating, npsScore?, comment?, attendeeName?, isHighlighted, createdAt |
| EventTestimonial / public | id, eventId, authorName, authorRole?, authorTitle?, avatarUrl?, quote, rating?, mediaUrl?, mediaType?, isHighlighted, reviewIcon? (null) |
| SessionPullQuote / public | id, quoteText, speakerName?, sessionId |
| SessionReview / moderation | id, eventId, sessionId, rating, comment?, attendeeName?, status, isHighlighted, source, createdAt |
| EventReview / moderation | id, eventId, rating, npsScore?, comment?, attendeeName?, status, isHighlighted, source, createdAt |
| EventTestimonial / moderation | id, eventId, authorName, authorRole?, authorTitle?, avatarUrl?, quote, rating?, mediaUrl?, mediaType?, captionsUrl?, mediaPosterUrl?, status, isHighlighted, source?, consentedAt?, orderIndex, createdAt, updatedAt |
| SessionPullQuote / moderation | id, eventId, sessionId, quoteText, speakerName?, status, source, displayOrder, sourceExcerpt?, publishedAt?, createdAt, updatedAt |

The public testimonial shape omits undefined eventName/eventSlug, like the single-event loader. Numeric rating, NPS, orderIndex and displayOrder fields are integers; highlight is boolean; narrative fields use envelopes; remaining fields are strings or the declared null. Internal selections for eligibility/cursor generation are not serialized. Reverting the MCP adapter removes all eleven descriptors without rewriting feedback or audit history. With the adapter registration reverted, run `EXPECT_MCP_FEEDBACK_ABSENT=1 npx vitest run tests/unit/mcp-capabilities.test.ts --maxWorkers=2` to check registry absence. Persisted audit-history/state inspection after deployment remains an authorized operator check, not a unit-test claim.
