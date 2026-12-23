---
name: cos-run-launch
description: >-
  Lifecycle workflow: take a conference from new event through settings, seed
  FAQ, and a pre-publish checklist on ConferenceOS. Uses create_event only when
  tools/list returns it (cos_admin API-key principals only — Clerk humans are
  hard-blocked from system-tier tools). Clerk-authenticated organizers run from
  update_event / upsert_faq onward. Use when the user says "launch an event",
  "create the conference", "seed FAQ", "pre-publish checklist", or "run launch".
---

# cos-run-launch — new event to published

Workflow skill for the **organizer skills library**. Ends in a pre-publish
checklist with explicit human gates — not silent go-live.

## Companions (edit without forking this skill)

| File | Purpose |
|------|---------|
| `launch-checklist.md` | Pre-publish gates (editable) |
| `seed-faq.md` | Default FAQ set to upsert (editable) |

## Auth reality (read carefully)

| Principal | `create_event` / `list_all_events` / `create_api_key` | Event content writes |
|-----------|------------------------------------------------------|----------------------|
| **cos_admin API key** | Yes (system tier) | Yes |
| **event_admin API key** | No | Yes (`update_event`, `create_session`, `upsert_faq`, …) |
| **Clerk human with mcpAdmin** | **No** — hard-blocked from system tools | Yes (event_admin content tools) |

State this plainly at the start of the run. If the user is a Clerk organizer and
the event does not exist yet, they create the event in the organizer UI (or a
deployment operator mints a cos_admin key). **This skill then continues from the
update step onward.**

Never instruct anyone to paste an API key into chat. Point at
`/organizer/admin/mcp-access` for human MCP enablement and event-scoped key
minting on the deployment.

## Required capability (discover at runtime)

1. Call `tools/list`.
2. **Create path (API key cos_admin only):** `create_event` present.
3. **Configure path (event_admin or cos_admin):** `update_event`, `upsert_faq`;
   reads `get_event_info`, optionally `get_venue_info`.
4. If a needed write is missing, draft the intended state and hand it to a
   human — never claim the event was created or published.

## Steps

1. **Name the goal.** Confirm organization intent: event name, slug preference,
   start/end dates, timezone, format (in-person / virtual / hybrid).
2. **Discover tools.** Call `tools/list`. Announce which launch path is available.
3. **Create (only if `create_event` is returned).**
   - Dry-run the create payload (name, dates, timezone, optional slug/status).
   - Require explicit human confirm.
   - Call `create_event`. Record returned event id/slug.
   - If `create_event` is **not** returned, ask for the existing event id/slug
     (or stop for UI create) and continue at step 4.
4. **Confirm target event** by name and ID for all subsequent writes.
5. **Configure.** Using `update_event` when present, dry-run then confirm:
   description, status (usually DRAFT or COMING_SOON until final publish),
   CFP/ticket toggles, support email, socials, agent greeting if used,
   capacity. Do not set PUBLISHED until the checklist is green.
6. **Venue / rooms.** Capture venue facts via available reads or human input.
   Note: room/venue *writes* may be outside current MCP surface — draft for
   the organizer UI when tools are absent.
7. **Seed FAQ.** Read `seed-faq.md`. For each item, dry-run `upsert_faq`
   (question, answer, category, isPublished=false by default unless organizer
   wants public draft FAQs). Confirm the batch, then write one by one.
8. **Pre-publish checklist.** Walk `launch-checklist.md` with live reads where
   possible. Discover `list_projects({eventId?, limit?})` (default 50, maximum
   200), `get_project({eventId?, projectId})`,
   `list_project_templates({eventId?})`, and `get_event_plan({eventId?, projectId})`
   for project, task, milestone, persisted Playbook and resolved plan context.
   These require event-admin access; system-wide keys must name `eventId` even
   for global templates. They never seed templates or change planning data.
   `get_event_plan` returns `{plan: null}` when the authorized project has no plan;
   it excludes document notes and room diagnostics. Every unchecked critical
   item blocks a recommend-to-publish.
9. **Publish gate.** Only if the human explicitly requests publish **and**
   critical checklist items pass, dry-run `update_event` status→PUBLISHED (or
   the deployment's published status enum), confirm again, then write.
10. **Summarize.** Event id/slug, what was written, open checklist items, next
    human steps (tickets, CFP open, branding assets not on MCP).

## Judgment calls

- **Never infer the event.** After create, re-state the id before writes.
- **Draft by default.** Prefer DRAFT/COMING_SOON and unpublished FAQs until
  the human clears the checklist.
- **System tools.** If the user expects `create_event` but only sees event_admin
  tools, explain the cos_admin API-key requirement — do not invent a workaround
  that pastes secrets into chat.
- **Missing tools.** Produce a completed draft checklist + FAQ content as the
  handoff package.

## Guardrails

- Batch FAQ upserts require dry-run + confirm.
- Policy/legal text is version-sensitive — do not invent policies; use organizer
  wording.
- PII and credentials never belong in FAQ answers or chat logs.
- This skill does not mint keys for the user; it may *describe* that a cos_admin
  principal can call `create_api_key` when that tool is present.
