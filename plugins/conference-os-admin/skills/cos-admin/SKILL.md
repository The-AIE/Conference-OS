---
name: cos-admin
description: The ConferenceOS admin command menu — prints every cos-admin-* operations skill with its purpose and example trigger phrases so an operator can choose what to run against a live conference. Use when the user says "cos admin", "cos admin help", "admin menu", "what admin skills are there", "what can I do with the conference", "list the admin options", or opens an operations session unsure where to start. Entry point / router for the admin suite.
---

# cos-admin — ConferenceOS operations menu

These skills operate through a separately configured HTTP MCP connection to a deployed ConferenceOS instance; they never change application code or deployments. Use an event-scoped API key with the `mcp` scope and confirm the target event ID before a tool call.

The current server surface is read-only: `get_event_info`, `list_sessions`, `list_speakers`, `get_registration_status`, `search_faq`, `get_venue_info`, and `list_sponsors`. Administrative writes and role-filtered tool discovery are tracked in issue #102. Never claim a mutation succeeded unless `tools/list` returned the matching write tool and its call succeeded.

When invoked, render the menu, then ask which the user wants (or route directly if they already named the task). Always confirm the target event before any write.

---

**Run a live conference — what would you like to do?**

- **cos-admin-event** — read event and venue details now; prepare guarded settings changes when write tools exist.
- **cos-admin-program** — list the published schedule and speakers now; prepare program changes when write tools exist.
- **cos-admin-sponsors** — list sponsors and tiers now; prepare sponsor-program changes when write tools exist.
- **cos-admin-attendees** — check one registration status now; prepare attendee operations when write tools exist.
- **cos-admin-messaging** — preview a consent-safe broadcast plan; send only if a broadcast write tool exists.
- **cos-admin-reports** — summarize current reads; run/export broader reports only if report tools exist.

---

## Routing rules

- If the user already stated a concrete task, invoke the matching skill directly.
- Call `tools/list` at runtime. Use only a returned tool, respect its input schema, and report unavailable capabilities plainly.
- Anything touching money, consent, or PII is sensitive. Confirm scope and audience before any future write and preserve attendee consent.
- To change CODE (features, fixes, schema, deploys) rather than data, this is the wrong suite — that's the `conference-os-dev` plugin; run `cos` for its menu.
