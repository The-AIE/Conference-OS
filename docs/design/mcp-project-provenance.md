# MCP project-write provenance and PATCH contract

Status: design only, based on `origin/main` at `81aaff7`.

This document defines a future contract for `create_task`, `update_task`, `update_milestone`, and
`add_task_note`. It delivers no tools, registration, runtime behavior, schema, authorization,
identity policy, or notification change. Task notes remain human/Clerk-only for 1.1. This document
is not evidence that issue #180 is complete.

## Current sources and boundary

The current UI has exactly five primary actions relevant to this design:

- [`createTaskAction`](../../src/app/%28admin%29/organizer/events/%5Bslug%5D/projects/actions.ts#L211)
  and [`updateTaskAction`](../../src/app/%28admin%29/organizer/events/%5Bslug%5D/projects/actions.ts#L317),
  called by [`TaskDrawer.submit`](../../src/app/%28admin%29/organizer/events/%5Bslug%5D/projects/%5BprojectId%5D/task-drawer.tsx#L95).
- [`createMilestoneAction`](../../src/app/%28admin%29/organizer/events/%5Bslug%5D/projects/milestone-actions.ts#L36)
  and [`updateMilestoneAction`](../../src/app/%28admin%29/organizer/events/%5Bslug%5D/projects/milestone-actions.ts#L90),
  called by [`MilestoneModal.submit`](../../src/app/%28admin%29/organizer/events/%5Bslug%5D/projects/%5BprojectId%5D/milestone-modal.tsx#L97).
- [`addTaskNoteAction`](../../src/app/%28admin%29/organizer/events/%5Bslug%5D/projects/task-collab-actions.ts#L46),
  called by [`TaskCollabPanel.submitNote`](../../src/app/%28admin%29/organizer/events/%5Bslug%5D/projects/%5BprojectId%5D/task-collab-panel.tsx#L118).

The persisted fields are declared on [`ProjectMilestone`](../../prisma/schema.prisma#L4721),
[`ProjectTask`](../../prisma/schema.prisma#L4740), and
[`ProjectTaskNote`](../../prisma/schema.prisma#L4801). The full-form parsers apply defaults and
convert date strings; they are not strict PATCH validators:
[`parseTaskInput`](../../src/lib/project-task-forms.ts#L164) and
[`parseMilestoneInput`](../../src/lib/project-task-forms.ts#L211).

Current project MCP tools are read-only in the [`REGISTRY`](../../src/lib/mcp-tools/registry.ts#L22),
backed by [`projects.ts`](../../src/lib/mcp-tools/projects.ts#L113). The proposed write names are not
registered. Existing pure helpers and read interfaces are inputs, not mutation services.

This is a finite review of those named actions and fields. Playbook generation,
move/reschedule operations, reminder claims, and seed code are illustrative siblings only. This is
not an exhaustive inventory of every writer, consumer, import shape, or supported source suffix.

## Persisted provenance decisions

| Operation / persisted field | Current UI value and trusted source | Future API_KEY, including OAuth connector | Future direct CLERK |
|---|---|---|---|
| Task create / `createdByClerkId` (`String?`, no default) | Authorized `access.clerkUserId` | `null`: no authenticated human creator; never a key or key-owner ID | Nonempty server-authenticated Clerk subject; malformed human context rejects |
| Task create / `assigneeClerkId` (`String?`, no default) | Form choice checked against a same-event ACTIVE member's nonempty `userId` | Eligible supplied assignee or `null` | Same rule, independent of the acting human |
| Task update / `createdByClerkId` | Not written | Preserve, including existing `null`; supplied creator fields reject | Preserve; supplied creator fields reject |
| Task update / `assigneeClerkId` | Full-form supplied value is checked | Omission preserves; `null` unassigns; supplied non-null value must be eligible even if unchanged | Same PATCH contract; current UI full-form validation stays unchanged |
| Milestone create/update / human fields | No such fields exist on `ProjectMilestone`; create is UI context only | Nothing to map; no `create_milestone` tool is proposed | Nothing to map |
| Note add / `authorClerkId` (required `String`, no default) | Authorized `access.clerkUserId` | Reject without an independently authenticated human; the current API-key path supplies none | Nonempty server-authenticated Clerk subject after existing MCP authorization |
| Note add / `mentionedClerkIds` (`String[]`, default `[]`) | Sanitized body plus the existing resolver over ACTIVE event members | A denied API-key note cannot be made permissible by mention resolution | Resolver output, never caller-supplied recipient IDs |
| Note add / parent creator and assignee | Not modified | Preserve | Preserve |

This table is complete only for the named fields/actions; it excludes other creators and writers.

## Authentication, membership, and audit attribution

These concepts remain separate:

- **UI human U** is established by
  [`requireEventMemberAction`](../../src/lib/event-member.ts#L221). It resolves
  authenticated identity and applies current event permission rules, including
  the existing global-admin behavior.
- **MCP human H** is a server-verified direct Clerk principal with a nonempty
  subject. H is not a tool argument, an audit label, an API-key owner, or a
  guessed event member.
- **MCP API_KEY** includes an OAuth connector key. Connector minting stores
  `createdBy`, but [`resolveMcpAuth`](../../src/lib/mcp-auth.ts#L83) returns the
  principal as API_KEY with `clerkUserId: null`; explicit API-key auth currently
  takes precedence over the Clerk path.
- **Audit actor** remains the result of
  [`mcpAuditActor`](../../src/lib/mcp-acl.ts#L176): direct CLERK maps to HUMAN and
  API_KEY maps to AGENT. A HUMAN fallback label is not proof of H.
- **Event membership** and assignee eligibility are distinct from all three.
  Direct Clerk `mcpAdmin` yields an event-admin, system-wide MCP context, but it
  does not prove an EventMember row or `tasks:manage` membership.

Existing MCP roles, scopes, content-only limits, event targeting, and dispatch remain authoritative.
Event-scoped keys inherit their event and cannot conflict with it; system-wide principals must name
an event for ordinary event-tier tools, as enforced by
[`authorizeToolCall`](../../src/lib/mcp-acl.ts#L210). This design adds neither a membership bypass
nor a new membership guard.

### Human-only task notes in 1.1

API-key-only note creation is unavailable, including OAuth connector calls and dry runs. Never
derive `authorClerkId` from key ID, key owner, task creator, assignee, member email, audit fallback,
a fake or null subject, or tool input. An unverified simultaneous cookie does not create H, and this
design invents no combined-auth path. A valid direct Clerk principal remains under existing MCP
event-tier authorization; this adds no EventMember requirement and removes no UI guard. The UI's
`Former member` fallback is presentation for a real stored human absent from the display map.

## Strict PATCH contract

`update_task.patch` allows only `title`, `description`, `status`, `priority`, `milestoneId`,
`assigneeClerkId`, `startAt`, `dueAt`, `blockedReason`, and `tags`. Only `description`,
`milestoneId`, `assigneeClerkId`, `startAt`, `dueAt`, and `blockedReason` accept explicit `null`.

`update_milestone.patch` allows only `name`, `dueAt`, `status`, and `sortOrder`; only `dueAt`
accepts explicit `null`. Null `title`, `name`, `status`, `priority`, `tags`, or `sortOrder` rejects.
Creator/author fields, `eventId` or `projectId` inside a patch, task `completedAt` or `sortOrder`,
actor objects, and every other unknown key reject.

A missing patch, `null`, an array, another non-object, or an empty object rejects with
`No fields update`. Unknown keys reject even alongside valid keys. These shape/allowlist failures
occur before task, project, or milestone reads, although authentication and dispatch may have run.
The existing
[`buildPatch`](../../src/lib/mcp-tools/_shared.ts#L116) drops null and ignores
unknown keys, so it cannot be reused as this boundary.

### Presence, normalization, and dependencies

Track own-property presence independently from values. Apply parser-equivalent trimming, enum,
length, and calendar-date rules without turning create defaults into writes. A stored record may
inform validation but is never written back as a whole merged snapshot. Persist only supplied
normalized fields plus required status-derived fields when `status` itself is supplied.

Losslessly bridge stored task `startAt`/`dueAt` and milestone `dueAt` Dates to ISO strings when
current parser validation needs retained values. Explicit strings or allowed nulls win. Omitted
dates, tags, priority, assignee, milestone, and milestone `sortOrder` are never re-emitted.

An unrelated title edit does not rewrite `completedAt` or `blockedReason`.
An explicit status transition derives `completedAt` through the existing
[`deriveTaskCompletedAt`](../../src/lib/project-task-core.ts#L187); leaving
BLOCKED clears the reason through
[`deriveBlockedReason`](../../src/lib/project-task-core.ts#L201). Remaining
BLOCKED with an omitted reason preserves it; an explicit reason is normalized
against the effective status.

### Assignees and target relationships

A supplied non-null assignee must be an ACTIVE member's nonempty linked `userId` in the authorized
event. Unknown, inactive, other-event, and null-userId choices fail with
`Assignee is not an active team member`; a supplied unchanged ID is still checked. Omission
preserves an inactive legacy assignee without revalidation; explicit null unassigns.

Supplied milestone references must belong to the task's project. Task, project, and milestone
targets must belong to the dispatcher-authorized event. Unknown, cross-event, and wrong-project
targets use future response `Target not found for this event` through the existing MCP envelope.
Current UI strings remain unchanged; infrastructure failures are not promised as not-found.

### No-op and concurrency

After validation and a coherent scoped read, compare strings after canonical normalization, dates
by UTC milliseconds with null distinct, tags as ordered trimmed arrays, and enums/numbers exactly.
Equal input returns `changed: false` with no mutation, `updatedAt`, activity, notification, or tool
audit. Unknown keys and invalid supplied assignees still reject before no-op handling.

For a changed write, before-state, dependency derivation, field-mask update, and audit are one
coherent concurrency unit. A serialization conflict must re-read and recompute with existing
transaction/retry facilities, not a new schema version field. Disjoint patches preserve both
results. Overlapping supplied fields follow serialization and the last successful write; omitted
fields never follow whole-row last-write-wins. A title-only patch interleaved with reassignment
neither restores the old assignee nor emits reassignment. The UI is not claimed concurrency-safe.

## Future side-effect boundary

Dry run defaults to `true`; only literal boolean `false` permits a write. Strings and numbers
reject. A dry run performs the same authorization, input, target, relationship, assignee, and
human-subject validation, then returns a normalized plan without any side effect.

Each committed changed MCP mutation must create exactly one tool-specific audit
row using unchanged `mcpAuditActor` attribution and
[`auditLogCreateData`](../../src/lib/mcp-tools/_shared.ts#L136). Business mutation
and audit use the same transaction-local client; event context belongs in the
diff because [`AuditLog`](../../prisma/schema.prisma#L1871) has no `eventId`.
Audit failure rolls back the mutation. No root-client query runs inside the
callback. UI, failure, no-op, and dry-run paths gain no MCP audit, and the
dispatcher adds no write `MCP_TOOL_CALL` row.

Activities keep their current triggers; milestone update gains no invented
activity. Notifications run only after successful commit, make the same helper
calls as equivalent UI transitions, and retain persisted `updatedAt` or note-ID
idempotency anchors. This includes the current null-unassignment call, whose
assignment helper returns without delivery, and no blocked-on-create invention.
Ordinary status edits do not become assignment calls. Human note mentions use
the saved note ID. Existing note post-persistence activity, mention, and
revalidation handling remains fail-soft. This defines constraints, not a new
service module, provider policy, delivery guarantee, or retry design.

## Future negative-case matrix

These are review requirements for later runtime tests, not tests implemented by
this document. Later tests must assert resulting rows and absent side effects
with controlled interleavings.

| Case | Required future result |
|---|---|
| Ordinary API key or OAuth connector adds a note using forged author/`createdBy` or an unverified cookie | Reject; no fabricated H, note, activity, notification, or tool audit |
| CLERK context lacks a subject although `mcpAuditActor` has a HUMAN fallback | Reject the human-requiring mutation; do not change the audit helper |
| Valid direct Clerk `mcpAdmin` is not a target-event member | Retain existing MCP authorization and legitimate human provenance; do not claim UI membership or invent a denial guard |
| UI REVIEWER; wrong slug/event; missing event target; cross-scoped API key | Existing authorization fails closed before mutation; no tier or `noEventTarget` bypass |
| Task title-only patch on a populated row, concurrent with assignee/status/date edit | Write only title; preserve concurrent fields; emit no assignment from stale state |
| Milestone name-only patch on DONE milestone with due date and sort order | Preserve status, due-at instant, and sort order; exercise Date-to-string bridge |
| Omitted dates vs supplied override vs explicit null, for task and milestone | Omit preserves; valid override replaces; null clears only an allowed field |
| Unknown plus valid key; empty/omitted patch; null/array patch | Reject before target reads; no stripped key, default, or side effect |
| Null title/name/status/priority/tags/sortOrder | Reject; parser `sortOrder` null sentinel is not storage nullability |
| Inactive stored assignee omitted vs supplied unchanged vs explicit null | Preserve omission; reject supplied ineligible ID; permit unassignment |
| Normalized-equal strings/dates/tags, including null equality | `changed: false`; no write, `updatedAt`, activity, notification, or tool audit |
| Explicit DONE/BLOCKED transition vs unrelated edit | Derive only required status dependencies; unrelated edit does not repair or reset them |
| Changed MCP mutation whose audit fails | Roll back business mutation; no post-commit effects; UI gains no MCP audit |
| Equivalent assigned create, reassignment, unassignment, ordinary status edit, BLOCKED transition, and human note mentions | Match actual UI helper calls and omissions, including null-unassignment call; do not invent blocked-on-create |
| Dry run omitted/true vs false; invalid string/number | Omitted/true plans only; literal false writes after all checks; invalid types reject |

Existing tests do not prove unimplemented handlers satisfy this matrix; this document changes none.

## Scope, dependencies, and rollback

The current #179 read adapters and #223 actor mapping provide no PATCH mutation or human note-author
resolution. Future implementation needs a fresh contract, red-first tests, and risk classification.
This design does not authorize non-human notes or discharge any future auth gate.

Out of scope are runtime extraction or registration, RBAC/capability docs,
roles/scopes/tiers, ACL edits, UI changes, schema/migrations, identity or
membership policy, real data, secrets/configuration, hosted services,
notification/provider/reminder changes, attachments/team management,
delete/move/reschedule/playbook/reanchor tools, unrelated #192, dependencies,
workflows, scanners, source inventories, fingerprints, generated baselines,
reviewed copies, attestations, and scanner exceptions.

No executable coverage checker accompanies this finite review. The design makes no whole-tree
coverage claim and pins no document or source digest. Rollback is reviewed removal of this document;
there is no deploy, migration, data cleanup, secret rollback, or notification recall.
