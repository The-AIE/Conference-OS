---
name: cos-admin
description: >-
  The ConferenceOS organizer operations menu — lists entity skills (cos-admin-*)
  and lifecycle workflow skills (cos-run-*) so an operator can choose what to run
  against a live conference. Use when the user says "cos admin", "cos admin help",
  "admin menu", "what admin skills are there", "what can I do with the conference",
  "list the admin options", "organizer skills", or opens an operations session
  unsure where to start. Entry point / router for the organizer skills library.
---

# cos-admin — ConferenceOS organizer operations menu

These skills operate through a separately configured HTTP MCP connection to a
deployed ConferenceOS instance. They never change application code or
deployments.

**Capability is discovered at runtime.** Call `tools/list` on the connected
server and treat that result as the only source of truth for what this
principal can do. Do not hardcode a tool inventory from memory or from this
file. Role filtering is enforced server-side (see `docs/MCP-RBAC.md`).

**Credentials.** Prefer event-scoped API keys with the `mcp` scope, or a Clerk
human with `mcpAdmin` enabled at `/organizer/admin/mcp-access`. Never ask the
user to paste an API key into chat. Point them at key minting on their
deployment (cos_admin `create_api_key` when available) and at MCP access
settings. Confirm the **target event ID by name** before any write.

When a requested write tool is absent from `tools/list`, **draft the change and
hand it to a human** — never claim the mutation succeeded.

When invoked, render the menu, then ask which the user wants (or route directly
if they already named the task).

---

**Run a live conference — what would you like to do?**

### Lifecycle workflows (prefer these for multi-step work)

- **cos-run-cfp** — CFP triage → scored decisions → gated `set_cfp_status` batch.
- **cos-run-schedule** — accepted talks → conflict-checked grid → gated session writes.
- **cos-run-launch** — new event → settings → seed FAQ → pre-publish checklist
  (`create_event` is cos_admin **API-key only**; Clerk humans start at update).

### Entity skills (ad-hoc reads and single edits)

- **cos-admin-event** — event / venue reads; guarded settings writes when exposed.
- **cos-admin-program** — sessions / speakers / CFP; program writes when exposed.
- **cos-admin-sponsors** — sponsor roster reads; sponsor writes when exposed.
- **cos-admin-attendees** — registration status; attendee writes when exposed.
- **cos-admin-messaging** — consent-safe broadcast plans; send only when exposed.
- **cos-admin-reports** — daily staff brief, overdue tasks, open and pending support cases, and available reports.

---

## Routing rules

- If the user already stated a concrete task, invoke the matching skill directly.
- Prefer a **cos-run-*** workflow when the job is lifecycle-shaped (CFP batch,
  full schedule build, launch a new event). Use **cos-admin-*** for one-off
  lookups or single-record edits.
- Call `tools/list` at runtime. Use only a returned tool, respect its input
  schema, and report unavailable capabilities plainly.
- Batch mutations always produce a dry-run diff and require explicit human
  confirmation before any write.
- Anything touching money, consent, or PII is sensitive. Confirm scope and
  audience before any write and preserve attendee consent.
- To change **code** (features, fixes, schema, deploys) rather than event data,
  this is the wrong suite — follow the repository's `AGENTS.md` instead.
