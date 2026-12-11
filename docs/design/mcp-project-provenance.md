# MCP project-write provenance contract

Status: **design only; implementation HOLD for API-key task notes**. This document
completes only the first admissible unit of [issue #180](https://github.com/The-AIE/Conference-OS/issues/180).
It does not register tools, change identity policy, or authorize implementation of
held rows. The [single issue comment](https://github.com/The-AIE/Conference-OS/issues/180#issuecomment-6870316662)
was read in full; its refinements are explicitly advisory (“not folded”), not claims
about current behavior. The amended issue body's provenance boundary controls.

Source baseline: `044026a3392cab3d42469d4713b5ffef5d803c87` (`origin/main`,
2026-12-11 audit). All source citations below are immutable links at that
SHA. Re-run the inventory before implementation or refreshing this design's baseline.
Live PR files **and bodies** were checked before editing: #708, #702, #691,
#688, #639, #637, #357, #327, #28 and #3. None claimed this design file.
#327 and #637 overlap `projects/actions.ts`; this unit does not edit it.

## Reading the contract

`U` means the authenticated subject returned as `access.clerkUserId` by
`requireEventMemberAction(eventId, 'tasks:manage')`. Its source is
`getEventMemberAccess` → `resolveCurrentIdentity`; the returned actor must match
the resolved subject. Global admins may pass without an EventMember row. This
is distinct from assignee eligibility. UI actions authorize first, then verify
that the slug resolves to that event ([E], [A], [M], [N]).

`H` means a nonempty authenticated `ctx.clerkUserId` on a server-established
`principalType: 'CLERK'` MCP context, constructed by the authentication paths in
[AUTH]. Future adapters must carry that human subject separately from the audit
actor. `mcpAuditActor` deliberately falls back to `ctx.keyId` when a Clerk subject
is absent; **`actorType: 'HUMAN'` alone is not proof of a human subject** ([K],
[ACTORTEST]). Preserve that audit fallback, but reject a human-requiring mutation
with such a malformed context. Never use the fallback in a Clerk field.

`V` means a supplied assignee ID accepted only after `parseTaskInput` and a
same-event ACTIVE membership lookup: `listEventMembers` → nonempty `userId`s →
`isEligibleAssignee`. It is not the acting user, a membership row ID, or an API-key
ID. The UI options come from the same members via the project page; client input
is still untrusted ([PAGE], [DRAWER], [A], [E], [T]). An invited member whose
`userId` is null cannot be selected by this contract. Existing membership links
are trusted by this check; it does not perform a new Clerk directory lookup.

All MCP outcomes in the tables are **future admissibility constraints**, not
currently callable behavior. API-key audit/activity actors must be the unchanged
`{ actorType: 'AGENT', actorId: ctx.keyId }`; Clerk MCP actors must be the unchanged
result of `mcpAuditActor(ctx)`; UI activity remains HUMAN/U. Neither API-key
ownership nor tool arguments establish a human author. Reject supplied
`createdByClerkId`, `authorClerkId`, actor overrides, and unsupported patch keys;
do not silently accept them because the existing form schemas strip unknown keys.

Future MCP adapters declare tier `event` through `makeDef` and use the dispatcher's
resolved event target and key scope ([AUD], [SERVER], [K]). API keys are not event
members: do not route them through `requireEventMemberAction` or a fabricated
Clerk session. UI wrappers keep their existing `tasks:manage` check. An allowed
MCP role or event scope grants operation authority, not a human identity for a
persisted Clerk field.

## Persisted field contract

All types/defaults below come from `ProjectTask`, `ProjectMilestone` and
`ProjectTaskNote` in [S]. `String?` has no explicit schema default; omission
persists SQL null on create. “Preserve” includes preserving existing nulls; it
does not authorize overwriting history. Rejection IDs refer to the red-first
matrix below. Each primary path has a row even when it has no Clerk columns.

| ID / exact source symbol | Human-only persisted field | Schema nullability/default | Current UI value and trusted source | API-key MCP AGENT outcome | Clerk MCP HUMAN / UI HUMAN outcome | Rejecting case |
|---|---|---|---|---|---|---|
| T-C1 [A] `createTaskAction` | `ProjectTask.createdByClerkId` | `String?`, no explicit default | U, assigned server-side; not in drawer input | Null represents no authenticated human creator; supported by nullable schema and explicit seed semantics [SEED], never key ID | H / U; reject missing H instead of using audit fallback | R1, R2 |
| T-C2 [A] `createTaskAction` | `ProjectTask.assigneeClerkId` | `String?`, no explicit default | Drawer member ID V, or empty selection → parser null | V or null (unassigned); never default to actor/key owner | Same V/null, independently of H/U | R3 |
| T-U1 [A] `updateTaskAction` | `ProjectTask.createdByClerkId` | `String?`, no explicit default | Not written by update; original creator preserved | Preserve, absent from allowed patch | Preserve for H / U | R4 |
| T-U2 [A] `updateTaskAction` | `ProjectTask.assigneeClerkId` | `String?`, no explicit default | Full-form V or empty → null, rechecked for membership | Supplied V rechecked; explicit null unassigns; omitted patch field preserves stored value | Same patch contract for MCP H; current UI still full-form V/null | R3, R5 |
| M-C [M] `createMilestoneAction` | None: no creator, author or assignee columns | Not applicable; `ProjectMilestone` has no Clerk field | Modal sends name/dueAt/status; action assigns sortOrder; U authorizes but is not persisted on milestone | No human field to map; **no milestone-create tool in #180** | No human field to map; UI retains current action | R6 |
| M-U [M] `updateMilestoneAction` | None: no creator, author or assignee columns | Not applicable | Same modal, U authorizes; no attribution column | No human field to map; future `update_milestone` uses AGENT only for MCP audit | No human field to map; audit HUMAN for MCP, no new UI audit | R6, R7 |
| N-A1 [N] `addTaskNoteAction` | `ProjectTaskNote.authorClerkId` | **`String`, required, no default** | U, assigned server-side; panel sends body only | **HOLD N1:** no supported authenticated-human mapping; null, key ID and fabricated subject all forbidden | H / U; missing H rejects; never take author from note/tool input | R2, R8 |
| N-A2 [N] `addTaskNoteAction` | `ProjectTaskNote.mentionedClerkIds` | Non-null `String[]`, `@default([])` | `resolveMentionedClerkIds(parsed body, ACTIVE members)`; members' non-null `userId`s, deduplicated [C], [MENTION], [E] | Same recipient resolution is possible, but entire note operation remains HOLD N1 | Same resolved array; self-mentions remain persisted, email suppresses actor later | R9 |
| N-A3 [N] `addTaskNoteAction` | Parent task's `createdByClerkId`, `assigneeClerkId` | Both `String?`, no explicit defaults | Neither changed by adding a note | Preserve; no indirect rewrite to make author fit | Preserve | R4, R8 |

The task model has no `authorClerkId`; the note model has no `createdByClerkId`
or `assigneeClerkId`; milestones have none of those three. `mentionedClerkIds`
is included because it also persists human identifiers, although it records
recipients rather than authorship. `Project.createdByClerkId` and
`ProjectTemplate.createdByClerkId` are outside the four tools: creating a task
must not create or rewrite either parent provenance column.

Null task creators have concrete domain evidence beyond SQL nullability:
`seedAiSpaceJamDatabase` writes both generated and manual tasks with
`createdByClerkId: null`, and its Production Hub comment explicitly distinguishes
optional task creators from required note authors ([SEED]). This supports “no
known human creator”; it does **not** establish a human acting on behalf of an
API key, and does not authorize erasing existing creators. The seed is evidence
only, never a runtime fallback or an instruction to execute it.

## Complete write-site and caller inventory

Paths abbreviated in this table resolve through the source citations. Every
direct task/milestone/note create/update write under `src`, `scripts`, and
`prisma` at the baseline is classified, including sibling operations that must
not be accidentally absorbed into this extraction. Counts are call sites, not
rows; loops can create/update many rows. The deterministic check below freezes
the paths, operation counts, human-field declarations and core import consumers.

| Inventory ID | Exact source symbol / write sites | Caller and current human-field behavior | MCP applicability / rejecting check |
|---|---|---|---|
| W1 | [A] `createTaskAction`: task create ×1 | [DRAWER] `TaskDrawer.submit`; T-C1/T-C2 | Future `create_task`; R1–R3 |
| W2 | [A] `updateTaskAction`: task update ×1 | [DRAWER] `TaskDrawer.submit`; T-U1/T-U2 | Future `update_task`; R3–R5 |
| W3 | [A] `moveTaskAction`: task update ×2 (moved row, siblings) | [BOARD] `ProjectBoardManager.handleDragEnd` → `persistMove`; creator and assignee preserved; HUMAN/U activity and blocked notification | Sibling move tool excluded; R4 preservation regression |
| W4 | [M] `createMilestoneAction`: milestone create ×1 | [MODAL] `MilestoneModal.submit`; no human columns | UI only in this unit; R6 |
| W5 | [M] `updateMilestoneAction`: milestone update ×1 | [MODAL] `MilestoneModal.submit`; no human columns | Future `update_milestone`; R6/R7 |
| W6 | [M] `rescheduleTaskDatesAction`: task update ×1 | [TIMELINE] `ProjectTimeline.onBarPointerDown` → `onUp`; dates only; creator/assignee preserved | Reschedule tool excluded; R4 preservation regression |
| W7 | [N] `addTaskNoteAction`: note create ×1 | [PANEL] `TaskCollabPanel.submitNote`; N-A1–N-A3 | Future `add_task_note`, API-key HOLD N1; R8/R9 |
| W8 | [P] `createProjectFromPlaybookAction`: milestone create ×1, task create ×2 (plan tasks and superseded stubs) | [PBUI] `PlaybookModal.handleCreate`; creator U for both task branches; assignee omitted → null; milestones have no human columns | Playbook creation excluded; no AGENT mapping inferred from this UI path; R10 |
| W9 | [P] `applyPlaybookReanchorAction`: task update ×1, milestone update ×1 | [RAUI] `ReanchorBanner.applyShift`; dates only, preserves human columns; HUMAN/U project activity | Reanchor excluded; R4 preservation regression |
| W10 | [PLAN] `supersedeTaskAction`: task update ×1 | [DRAWER] `TaskDrawer` supersede button `onClick`; changes `supersededById` only | Supersession excluded; R4 preservation regression |
| W11 | [REM] `runProjectTaskReminderScan`: task updateMany ×2 | Inngest `projectTaskDueReminderCron`; watchdog scan separately redelivers claims without these writes; claims/releases `lastRemindedAt`; preserves creator/assignee; notification actor null | Scheduled reminder excluded; no human identity producer; R10 |
| W12 | [SEED] `seedAiSpaceJamDatabase`: milestone create ×1, task create ×2 | Script entrypoint; both task creator and assignee null; no task-note create (required author intentionally unavailable) | Seed excluded; supports null semantics only; R1/R8 |

No task-note update/upsert/createMany site exists in these roots. The three
`project-*-core.ts` modules are pure helpers, **not shared mutation services**.
`project-task-forms.ts` validates; actions write Prisma directly. There is no
existing actor union in those pure cores to “fix” into a write service.

| Core/action boundary | Every project-domain production consumer and relevant symbols |
|---|---|
| [F] `parseTaskInput` | [A] `createTaskAction`, `updateTaskAction` only; full-form parsing, no patch/no-op adapter |
| [F] `parseMilestoneInput` | [M] `createMilestoneAction`, `updateMilestoneAction` only |
| [T] `isEligibleAssignee`, `deriveTaskCompletedAt`, `deriveBlockedReason`, `rebalanceSortOrders` | [A] create/update/move; [F] also calls `deriveBlockedReason`; client consumers only group/filter/render |
| [G] milestone progress, timeline, date-shift helpers | `project-board-manager.tsx`, `project-timeline.tsx`, `milestone-summary-strip.tsx`; no persistence or actor mapping |
| [C] `parseNoteBody`, re-exported `resolveMentionedClerkIds` | [N] note add only; resolver implementation [MENTION]; `mergeTaskActivityTrail`/member display in [PANEL] do not create author identity |
| [NOTIFY] `notifyTaskAssigned`, `notifyTaskBlocked`, `notifyTaskMentions` | [A] create/update/move; [N] add note; `notifyProjectTaskCollaborator` additionally used by [REM] |
| Sibling parsers/helpers | `project-template-core.ts`, `organizer-plan-import-core.ts`, `sample-playbook.ts` consume task types/constants; playbook actions materialize writes explicitly in W8/W9 |
| Other core consumers | Upload, image and profile consumers reuse attachment/URL/error helpers only; their complete import-file inventory is in the executable coverage block, not omitted as potential write callers |

The action modules also export project CRUD/status, team membership, milestone
delete, task delete, attachment delete and collaboration reads. Those operations
are not task/milestone create/update or note-add paths. Deleting a milestone can
set task `milestoneId` null through the schema relation, but cannot synthesize a
Clerk field. Attachments have their own `uploadedByClerkId` and upload flow; they
are explicitly outside #180. No API v1 task write route or existing MCP task write
handler appears in the inventory. Test callers are covered by the existing suites
listed below; they are not trusted production identity producers.

## Audit and activity are separate provenance domains

| Destination / exact symbol | Existing schema and source | Future boundary, without changing UI behavior |
|---|---|---|
| `AuditLog` via [AUD] `auditLogCreateData` / `audit` | Required `actorType: ActorType`, `actorId: String`, no defaults; `action`, `entityType`, `entityId`, nullable JSON `diff`; schema has **no eventId column** | MCP AGENT/key ID or HUMAN/audit actor exactly as [K]. Include resolved event ID in diff along with before/after or created object. No Clerk-field inference. |
| `DomainEvent` via [ACT] `recordActivity`, [NAMES] `normalizeActivityWrite` | Required actorType; nullable actorId; normalizer defaults SYSTEM/null if omitted; eventId is a real column | Future shared path passes actor explicitly; preserve existing activity names/triggers. AGENT remains AGENT. Never allow default SYSTEM to mask an omitted MCP actor. |
| Business rows, above | `createdByClerkId`, `authorClerkId`, `assigneeClerkId`, `mentionedClerkIds` | Human-only values follow field table, independently of AuditLog/DomainEvent actor IDs. |
| [NOTIFY] `actorClerkId` | Function argument, **not a persisted task field**; assignment/blocked/collaborator accept `string \| null`; mentions require `string` | H/U for humans; null is supported for assignment/blocked with no human actor. Note mention actor has HOLD N2, not permission to pass key ID. |

Current primary UI actions create **no AuditLog rows**. Task create emits
`projectTaskCreated`; task update emits `projectTaskStatusChanged` only when
status changes and `projectTaskAssigned` only when assignee changes. Note add
emits `projectTaskNoteAdded` with `project-task-note-added-${note.id}` idempotency.
Milestone create/update emit no activity. A future milestone MCP write therefore
gets its tool-specific audit but no invented milestone DomainEvent ([A], [M], [N]).

## Transactions and notification parity

The current primary actions do not wrap task/milestone/note persistence in a
transaction. `recordActivity` defaults to root Prisma and fail-soft behavior;
its explicit store plus `{ transactional: true }` variant exists but must not be
selected merely to make every side effect atomic ([ACT]). Playbook reanchor W9
already uses that variant, and is a separate operation.

Future #180 writes require one tool-specific audit callback on the **same
transaction client** as the mutation: `MCP_CREATE_TASK`, `MCP_UPDATE_TASK`,
`MCP_UPDATE_MILESTONE`, or `MCP_ADD_TASK_NOTE`. Use `tx.auditLog.create` with
`auditLogCreateData`, not root-client `audit()` inside the callback. No root-client
query may run inside a transaction callback. Audit failure rolls back the business
write and prevents all post-commit notifications/activity. UI omits that callback
and must not acquire MCP audit rows. Successful write tools get no extra
`MCP_TOOL_CALL` row: [SERVER] reserves that server audit for reads.

Activity and notification sequencing must be specified and tested during the
later extraction: preserve the current post-persistence activity behavior and
calls below, after a successful MCP commit. Note add explicitly catches activity,
mention and revalidation failures after persistence and returns the saved note ID;
there is no durable retry queue for that note bookkeeping ([N]). Assignment and
blocked helpers swallow delivery failures, but a throwing activity/revalidation
call in task actions can still reach their outer catch after the task is saved.
Do not claim the entire current task action is transactional or uniformly fail-soft.
UI wrappers retain revalidation; request-independent mutation code must not read
Clerk session state or fabricate a server-action request.

| Trigger / action | Current calls and effects that future parity tests must distinguish |
|---|---|
| Create assigned task, even initially BLOCKED | [A] calls `notifyTaskAssigned` once; no `notifyTaskBlocked` call on create |
| Create unassigned | Neither assignment nor blocked call |
| Reassignment to different non-null V | `notifyTaskAssigned` once for new V; no old-assignee notification |
| Unassignment | Update calls `notifyTaskAssigned` once **with null**; helper immediately returns, no email/chat. Comparing only delivered emails misses this contract. |
| Status-only change, same assignee, not entering BLOCKED | No assignment/blocked call; status activity only |
| Newly BLOCKED with non-null post-change assignee | `notifyTaskBlocked` once; reassignment in same edit can additionally call assignment; repeated BLOCKED does not trigger again |
| Note mentions | Resolver deduplicates active known recipients, retains self in persisted array; `notifyTaskMentions` once if array nonempty; collaborator suppresses self email |
| Milestone create/update | No task notifications |

Assignment email key is
`project-task-assigned-${taskId}-${assigneeClerkId}-${updatedAt}`; blocked email
key is `project-task-blocked-${taskId}-${updatedAt}`; assignment/blocked chat keys
are `project-task-${kind}:${taskId}:${updatedAt}`. These use the persisted task
write's `updatedAt`, not wall-clock time. Mention email key is
`project-task-mention-${taskId}-${recipientClerkId}-${noteId}` ([NOTIFY], [C]).
Chat delivery is independent of assignee email/self suppression, gated by the
existing PRODUCTION_TASK integration trigger and claimed-delivery ledger.
Null actor means no self-suppression; it does not mean null recipient or a new
notification trigger. Reminder behavior stays outside this extraction.

## Bounded owner decisions and separately gated producers

| Hold | Blocked rows / exact question for owner | Required producer before implementation; no policy selected here |
|---|---|---|
| N1 | N-A1 and therefore the entire API-key `add_task_note` operation: how may an AGENT-authored note be represented when `authorClerkId` is a required human subject? | A separately scoped **project-note actor-provenance schema/domain producer**, with additive migration safety and reader/display compatibility, if agent authorship is chosen; alternatively a separately scoped **authenticated on-behalf-of human identity producer** if delegation is chosen. Owner may instead retain human-only note creation. No such mapping is supplied by #179/#223, and this document chooses none of these policies. |
| N2 | Note mention delivery if N1 later permits no human author: what is the supported non-human actor input to `notifyTaskMentions`, currently `actorClerkId: string`? | A separately gated **project-note notification actor contract producer**, coordinated with N1, proving recipient/self-suppression and failure/idempotency semantics. Widening this argument or suppressing mentions is not authorized here. If N1 selects genuine authenticated-human delegation, that producer must prove the existing human argument instead. |

Malformed Clerk contexts with missing human subjects are rejection cases, not
permission to create another identity mapping. If a later proposal wants them to
succeed, it needs its own authenticated-human producer. #192 is unrelated to this
matrix. Any policy/schema/notification change requires the issue's Tier C owner
gate and fresh independent review; a documentation review cannot discharge that.
All runtime implementation remains outside this unit, including otherwise
admissible task updates and milestone updates.

## Producer dependency map

| Producer merged into baseline | Provides, with exact interface | Does not provide |
|---|---|---|
| [#179 via PR #706](https://github.com/The-AIE/Conference-OS/pull/706), `2ea266474866fdbbd23bb9a67a7b8c421f7c8e67` | [LOAD] `loadProjectList`, `loadProjectDetail`, `listProjectTemplates`, `loadProjectPlan`; explicit page adapters in `src/lib/project-page-adapters.ts`; [TOOLS] `listProjects`, `getProject`, `getProjectTemplates`, `getEventPlan`; four project read definitions in [REG] `REGISTRY` (other pre-existing read definitions were moved to `read-registry.ts` / `MCP_READ_TOOLS`); read-only template listing, event scoping, sanitized loader failures, ISO DTOs and [READTEST] | No write service, patch adapter, transaction callback, human mapper, assignee resolver for writes, notification extraction, note write or `create_milestone` tool. Read DTOs are not a safe mutation input contract; task reads omit creator and updatedAt. |
| [#223 via PR #714](https://github.com/The-AIE/Conference-OS/pull/714), `18d29c64331045ae29a43ebbf39e37ecfa07619d` | [K] `mcpAuditActor`: exact CLERK → HUMAN with `clerkUserId \|\| keyId`; all other runtime principal values → AGENT/keyId. [ACTORTEST] tests actual root/transaction audit payloads and spoof resistance; existing [AUD] forwards actor. | No schema change, human mapping, delegation, key-owner identity, write receipt, project-write authorization change, persisted Clerk-field policy, or notification solution. Actor union correction alone cannot make N1/N2 admissible. |
| Later #180 extraction, after holds resolved or explicitly excluded by owner | Explicit actor + separate trusted human provenance + typed input, shared by authorized UI/MCP adapters; transaction-local audit callback | Not delivered by this document; no new tools may be inferred from the table. |

## Future red-first test matrix

These are **tests to write before future behavior changes**, not claims that they
pass today. Use mocked Prisma and `handleMcpRequest` as [READTEST] does, plus real
UI actions against the same before-state. Assert persisted payloads and absence
of writes, not only that a helper was called. Do not weaken existing tests.

| Case | Rejecting fixture / mutation caught | Required observable result |
|---|---|---|
| R1 | API-key create copies audit actor/key ID or invented system user into task creator | Persist creator null only, AGENT audit/activity unchanged; HUMAN create persists H/U. Seed remains evidence, never executed. |
| R2 | CLERK context with absent/empty `clerkUserId`; HUMAN audit fallback still equals keyId; spoofed top-level/nested actor/creator/author | Human-requiring mutations reject before persistence/notifications; audit mapping tests stay unchanged; real H/U succeeds with exact subject. |
| R3 | Assignee is key ID, guessed subject, unknown ID, inactive member, member of another event, or invited member with null userId | Same UI error `Assignee is not an active team member`, no writes/activity/tool audit/notifications; same-event active V succeeds; null is unassigned. |
| R4 | Update attempts creator/author rewrite, or note add rewrites parent task; move/reschedule/reanchor/supersession accidentally overwrite creator/assignee | Unknown patch fields rejected; sibling actions preserve original human fields including nulls; note create leaves parent attribution untouched. |
| R5 | Omitted patch fields parsed as defaults; title-only patch against non-null stored `startAt`/`dueAt`; explicit date override; explicit null on title/status/priority/tags; equal normalized values | Merge supplied allowed fields with stored values before `parseTaskInput`, converting only preserved stored task `Date` values to ISO strings; an explicitly supplied date string or null wins unchanged. Title-only patch succeeds and preserves both stored date instants; explicit date overrides win. Omitted assignee preserved; explicit null clears only nullable fields; reject non-nullable null. Equal normalized patch returns `changed: false` and no mutation/activity/notification/tool audit. |
| R6 | Milestone create/update invents any Clerk column or persists tool actor in unrelated field | Exact allowed data shape has no human column; creator/author/assignee patch keys rejected; existing UI auth unchanged. |
| R7 | Milestone status omitted resets OPEN, due date omitted clears, sortOrder null slips through parser's internal sentinel | Future patch preserves omission; dueAt null clears; status/name/sortOrder null rejected; no-op writes nothing. |
| R8 | API-key note substitutes key owner, task creator, task assignee, key ID, fake subject or null for author | HOLD: no API-key note implementation until N1 resolved. Future supported/rejected behavior pinned by producer first; existing HUMAN/UI note persists authenticated author and cannot accept caller override. |
| R9 | Body contains unknown/inactive/duplicate/self mentions or caller supplies `mentionedClerkIds` | Persist exactly resolver output from active linked members; duplicates removed, unknowns absent, self retained; self email suppressed. Reject unsupported explicit recipients; do not silently create identity. |
| R10 | Extracting helper accidentally changes playbook/seed/reminder sibling behavior | Existing caller tests preserve generated creator U, seed nulls/no notes and reminder null actor/unchanged provenance; no new MCP entrypoint for those operations. |
| R11 | Empty/whitespace title, invalid status, impossible date; empty/sanitized-empty note | Exact parser errors from [F]/[C], e.g. `Task title is required`, `Invalid date`, `Milestone name is required`, `Note body is required`; pin actual enum parser error rather than invent a string; nothing written. |
| R12 | Empty/omitted patch, unknown keys, cross-event/unknown/wrong-project task or milestone | Empty patch rejects `No fields to update` before target read; uniform non-sensitive future tool not-found result, all side effects absent. Existing UI has distinct task/project/milestone messages; do not falsely claim it already returns one message. |
| R13 | dryRun omitted/true/nonliteral false, unauthorized tier, conflicting event scope, non-member assignee | Only literal false writes; dry run still validates scope/target/input/assignee and returns normalized plan, no mutation/activity/notification/tool audit. Existing dispatcher rejection shape retained. |
| R14 | Tool-specific audit callback throws; implementation calls root audit in transaction, adds UI MCP audit, or dispatcher double-audits writes | Rollback business write; no notification/activity after rollback; exactly one tool audit on changed MCP commit, zero on UI/failure/no-op/dry run, no write `MCP_TOOL_CALL`. Event ID in audit diff, not invented schema column. |
| R15 | Shared path bypasses notification module, invents blocked-on-create call, omits null-unassignment call, uses clock-based idempotency | Compare ordered UI/MCP notification calls and exact arguments for every trigger above, including calls not made; DB updatedAt/note ID anchors. HUMAN self-suppression and AGENT null actor tested separately. |
| R16 | Note activity/mention/revalidation throws after commit; retry would duplicate note | HUMAN note returns saved ID with fail-soft bookkeeping behavior preserved; audit failure before commit rolls note back. AGENT scenario awaits N1/N2; no false success before audit. |
| R17 | Two interleaved task updates leave mixed state/partial audit | Last-write-wins whole normalized mutation, no version field; rollback on audit failure; dates compared by instant and tags by order for no-op checks (future adapter tests). |

Existing regression anchors: `tests/unit/project-task-actions-event-scoped-authz.test.ts`,
`project-task-core.test.ts`, `project-task-forms.test.ts`, `project-collab-core.test.ts`,
`milestone-actions-event-scoped-authz.test.ts`, `task-collab-authz.test.ts`,
`project-task-board-actions.test.ts`, `project-task-notify-idempotency.test.ts`,
`mcp-project-tools.test.ts`, `mcp-agent-actor.test.ts`, and `mcp-capabilities.test.ts`
under the same unit directory. Preserve their assertions; extend future tests
with provenance-negative fixtures rather than changing expected human behavior.

## Deterministic coverage check

The following read-only Python check pins the complete direct writer inventory,
all production imports of the five core/form/notification modules, the Clerk
schema field inventory, and reviewed source fingerprints. It checks the working
tree only; it neither reads unrelated git objects nor contacts a service. It is a
snapshot coverage check, not a substitute for semantic review or the future
behavior tests. Aliased/dynamic/nested writes require manual re-audit; current
writers use direct delegates as enumerated above. Source fingerprints deliberately
fail after upstream edits so a reviewer must refresh the contract, not blindly
update counts. Run from the repository root:

```sh
python3 - <<'PY_CHECK'
from pathlib import Path
s = Path('docs/design/mcp-project-provenance.md').read_text()
exec(s.split('```python\n', 1)[1].split('\n```', 1)[0])
PY_CHECK
```

```python
from pathlib import Path
from collections import Counter
import hashlib
import re

EXPECTED_WRITES = {'scripts/seed-ai-space-jam.ts': {'projectMilestone.create': 1, 'projectTask.create': 2},
 'src/app/(admin)/organizer/events/[slug]/projects/actions.ts': {'projectTask.create': 1,
                                                                 'projectTask.update': 3},
 'src/app/(admin)/organizer/events/[slug]/projects/milestone-actions.ts': {'projectMilestone.create': 1,
                                                                           'projectMilestone.update': 1,
                                                                           'projectTask.update': 1},
 'src/app/(admin)/organizer/events/[slug]/projects/plan-actions.ts': {'projectTask.update': 1},
 'src/app/(admin)/organizer/events/[slug]/projects/playbook-actions.ts': {'projectMilestone.create': 1,
                                                                          'projectMilestone.update': 1,
                                                                          'projectTask.create': 2,
                                                                          'projectTask.update': 1},
 'src/app/(admin)/organizer/events/[slug]/projects/task-collab-actions.ts': {'projectTaskNote.create': 1},
 'src/inngest/project-task-reminders.ts': {'projectTask.updateMany': 2}}

EXPECTED_IMPORTS = {'project-collab-core': ['src/app/(admin)/organizer/events/[slug]/projects/[projectId]/project-board-manager.tsx',
                         'src/app/(admin)/organizer/events/[slug]/projects/[projectId]/task-collab-panel.tsx',
                         'src/app/(admin)/organizer/events/[slug]/projects/[projectId]/task-drawer.tsx',
                         'src/app/(admin)/organizer/events/[slug]/projects/task-collab-actions.ts',
                         'src/app/(admin)/organizer/events/[slug]/settings/sections/ai-agent.tsx',
                         'src/app/(admin)/organizer/events/[slug]/settings/sections/event-image-upload.tsx',
                         'src/app/(admin)/organizer/organization/organization-client.tsx',
                         'src/app/(public)/events/[eventSlug]/cfp/cfp-form.tsx',
                         'src/app/(public)/profile/profile-form.tsx',
                         'src/app/(public)/speaker/actions.ts',
                         'src/app/(public)/speaker/headshot-uploader.tsx',
                         'src/app/api/uploadthing/core.ts',
                         'src/components/bug-report-screenshot-field.tsx',
                         'src/components/hosted-image-field.tsx',
                         'src/inngest/project-task-reminders.ts',
                         'src/lib/bug-report-screenshot-upload.ts',
                         'src/lib/directory-profile.ts',
                         'src/lib/event-image-upload.ts',
                         'src/lib/ingest-external-images.ts',
                         'src/lib/organization-media-upload.ts',
                         'src/lib/project-task-notifications.ts',
                         'src/lib/testimonial-media-upload.ts'],
 'project-milestone-core': ['src/app/(admin)/organizer/events/[slug]/projects/[projectId]/milestone-summary-strip.tsx',
                            'src/app/(admin)/organizer/events/[slug]/projects/[projectId]/project-board-manager.tsx',
                            'src/app/(admin)/organizer/events/[slug]/projects/[projectId]/project-timeline.tsx'],
 'project-task-core': ['src/app/(admin)/organizer/events/[slug]/projects/[projectId]/milestone-modal.tsx',
                       'src/app/(admin)/organizer/events/[slug]/projects/[projectId]/project-board-manager.tsx',
                       'src/app/(admin)/organizer/events/[slug]/projects/[projectId]/project-timeline.tsx',
                       'src/app/(admin)/organizer/events/[slug]/projects/[projectId]/task-drawer.tsx',
                       'src/app/(admin)/organizer/events/[slug]/projects/actions.ts',
                       'src/lib/organizer-plan-import-core.ts',
                       'src/lib/project-milestone-core.ts',
                       'src/lib/project-task-forms.ts',
                       'src/lib/project-template-core.ts',
                       'src/lib/sample-playbook.ts'],
 'project-task-forms': ['src/app/(admin)/organizer/events/[slug]/projects/actions.ts',
                        'src/app/(admin)/organizer/events/[slug]/projects/milestone-actions.ts',
                        'src/app/(admin)/organizer/events/[slug]/projects/projects-list-manager.tsx'],
 'project-task-notifications': ['src/app/(admin)/organizer/events/[slug]/projects/actions.ts',
                                'src/app/(admin)/organizer/events/[slug]/projects/task-collab-actions.ts',
                                'src/inngest/project-task-reminders.ts']}

REVIEWED_SHA256 = {'src/lib/mcp-tools/registry.ts': '1ec516b8a215a9d601264e2a6d2d8393b849894965275827293bd7c928722b4d',
 'src/app/(admin)/organizer/events/[slug]/projects/[projectId]/reanchor-banner.tsx': 'd6168e87df66d86ae9bdfcf93e95ce21397b2fb09f37cb88b214f058825d9b46',
 'src/app/(admin)/organizer/events/[slug]/projects/playbook-modal.tsx': 'b92017bdc9cafb2d707c30422581229bcd93e67dbb9a5348d5416cfb7020f7f6',
 'prisma/schema.prisma': '4e16cb2a3c6d63203ed2745de6fc3dc46b3584fbe5d67a0c88a007c4e19b028c',
 'scripts/seed-ai-space-jam.ts': 'ab0f79f3f7e90ba8be5783cfc2c6b4051aa9c1ecb67fe99073586adc84544e48',
 'src/app/(admin)/organizer/events/[slug]/projects/[projectId]/milestone-modal.tsx': 'fa9842824f19885beb5ac758e2314d351bb862a899cc72507c57c8d923691860',
 'src/app/(admin)/organizer/events/[slug]/projects/[projectId]/page.tsx': '68c1b1d4cfe34fc15d4d336145357551024ea70d0624b533cc1c8f9d43721f38',
 'src/app/(admin)/organizer/events/[slug]/projects/[projectId]/project-board-manager.tsx': '5aa5ddb2d1388763d17822bd280410f555d7b51f8c57c9764d29ba1d4d9c0f73',
 'src/app/(admin)/organizer/events/[slug]/projects/[projectId]/project-timeline.tsx': '71b46c3e981510f7386b706a9f36cd6d54ee7c5dd6d71641669565e128204d74',
 'src/app/(admin)/organizer/events/[slug]/projects/[projectId]/task-collab-panel.tsx': '202c02bacd9f8e99ef5b31fe10598faf760ca1f288911be418c83afc55ca7282',
 'src/app/(admin)/organizer/events/[slug]/projects/[projectId]/task-drawer.tsx': 'adc58d557309294904a94ab2c47a921dc23a246713a499af176e49d7f8b87d7d',
 'src/app/(admin)/organizer/events/[slug]/projects/actions.ts': 'df4532358813298b727d7ab7afa5417cce103d16c38573a7857bc82db6b01c65',
 'src/app/(admin)/organizer/events/[slug]/projects/milestone-actions.ts': 'dd0fb08c488889f72f0926dcc322fb5165daaa230074a498e1d862ebeac6b1cd',
 'src/app/(admin)/organizer/events/[slug]/projects/plan-actions.ts': '4e241cfb3fdc03654bb069675ff75fd5898095e36551892f507b3f61ee67d4e5',
 'src/app/(admin)/organizer/events/[slug]/projects/playbook-actions.ts': 'f3ca17170c47bf2cf23ed51eddabd786b94aa8f3f1194d74e9dd736a7051a490',
 'src/app/(admin)/organizer/events/[slug]/projects/projects-list-manager.tsx': '3def2e0d912bd6c79b7b2e70b7049c20580b076c3ab852dfe3dd6c4a6e1d7504',
 'src/app/(admin)/organizer/events/[slug]/projects/task-collab-actions.ts': '0d034dc2682619f18a58475985048ff6c70f5c25400cb6822a208d34e41dff2c',
 'src/inngest/project-task-reminders.ts': 'f38bdaf8fe1acd45a75abbb76747aa8a71ae5a971392797c005c69a97051a1e5',
 'src/lib/activity-write-server.ts': '910b44703dfd0aa5cb49f124150dc745ccf42cf63a414a7a1d540cf722271532',
 'src/lib/activity-write.ts': 'fb1fae0ea5be4b3667be537e7b0de77d07f5fd7844ef746d49b115d515fffeaa',
 'src/lib/event-member.ts': 'e3f37f7878e36c82f09876610fa0b1570ca4ffd06c417be36c4fee0e2cc8c0a5',
 'src/lib/mcp-acl.ts': '23df4bded7df7e2fccb072c8796ef5c57353918ef8fe82733f55da584d69d003',
 'src/lib/mcp-auth.ts': '482985e4b7113a4512ebaf647608a4a39ccc779592a272274189e2160f0fe8a3',
 'src/lib/mcp-server.ts': 'a67fb905ef88cc2fb7c5ec83f366e750e7ee2193fd99c6d28ffa206526f2e1cf',
 'src/lib/mcp-tools/_shared.ts': '66c25b22f804e47080a2264a2b1d56e19c6aa60fb5b89a964fc2e19c3b8b9d64',
 'src/lib/mcp-tools/projects.ts': 'c51375f1f0b0fe47bd4306bca1e670289411bdfcccc946c1b75a146095c7250f',
 'src/lib/mcp-tools/read-registry.ts': '99ab6b427f013bf0f6d7881be0133967e197282d24540801cd705a6c383a1d31',
 'src/lib/project-collab-core.ts': 'dfc010d33f797b8bc52fc2420b14fa562bce3f512b04ca56a3be3c28fe5676da',
 'src/lib/project-loaders.ts': 'f3aaad5bb65b95f8767818654447cb54d33eeffd72004d39a3f1f2f56f808d48',
 'src/lib/project-milestone-core.ts': '119219bb1af588ae4ebaabd0461b2a87d518dea475055531f533a975cc4c53e3',
 'src/lib/project-task-core.ts': '1fcd7d9040712c5f406618773305cd4d05c13bdd3c75efdcf07b0a32cd606a05',
 'src/lib/project-task-forms.ts': 'dfaf819360753f962ac12da1043c846c50dcf5da75fa6d67fd2ebe6120ed733b',
 'src/lib/project-task-notifications.ts': 'aa9db781735114805a3575e0f298e33faa7c50bda0458df141499e98b34a8a71',
 'src/lib/support/case-notifications-core.ts': 'e3237f355bc338f326769f95fc0af137ed1d82b16cea6ded9351fd4cee13cc79',
 'tests/unit/mcp-agent-actor.test.ts': '1d7b5745758fb7a373908340d1f7df7454bf25fbc86d5394a348754c453cbb3f',
 'tests/unit/mcp-project-tools.test.ts': '3dc9920c468c7c4a5130016312a7e19d2738255007eafc9b6fb30134b2e50874'}

SOURCE_SUFFIXES = {'.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'}
EXCLUDED_SOURCE_PARTS = {'generated', 'vendor', 'node_modules', '.next'}
files = sorted(p for root in ('src', 'scripts', 'prisma')
               for p in Path(root).rglob('*')
               if p.suffix in SOURCE_SUFFIXES
               and not EXCLUDED_SOURCE_PARTS.intersection(p.parts))
pattern = re.compile(r'\b(projectTask|projectMilestone|projectTaskNote)\s*\.\s*(createMany|create|updateMany|update|upsert)\s*\(')
actual = {str(p): dict(sorted(Counter('.'.join(m) for m in pattern.findall(p.read_text())).items()))
          for p in files if pattern.search(p.read_text())}
assert actual == EXPECTED_WRITES, ('writer coverage drift', actual)
import_pattern = re.compile(r"(?:from\s*|import\s*\()\s*['\"]([^'\"]+)['\"]")
core_paths = {module: (Path('src/lib') / f'{module}.ts').resolve().with_suffix('')
              for module in EXPECTED_IMPORTS}
def resolved_core_import(importer, specifier):
    if specifier.startswith('@/'):
        resolved = (Path('src') / specifier[2:]).resolve()
    elif specifier.startswith('.'):
        resolved = (importer.parent / specifier).resolve()
    else:
        return None
    if resolved.suffix in SOURCE_SUFFIXES:
        resolved = resolved.with_suffix('')
    return next((module for module, path in core_paths.items() if resolved == path), None)
for module, expected in EXPECTED_IMPORTS.items():
    actual = [str(p) for p in files
              if any(resolved_core_import(p, specifier) == module
                     for specifier in import_pattern.findall(p.read_text()))]
    assert actual == expected, ('core caller drift', module, actual)
schema = Path('prisma/schema.prisma').read_text()
expected_fields = {
    'ProjectTask': [('assigneeClerkId', 'String?', ''), ('createdByClerkId', 'String?', '')],
    'ProjectMilestone': [],
    'ProjectTaskNote': [('authorClerkId', 'String', ''), ('mentionedClerkIds', 'String[]', '@default([])')],
}
for model, expected in expected_fields.items():
    body = re.search(r'^model ' + model + r' \{(.*?)^\}', schema, re.M | re.S).group(1)
    actual = re.findall(r'^[ \t]*(\w*ClerkIds?)[ \t]+(String(?:\?|\[\])?)[ \t]*([^\n]*)$', body, re.M)
    actual = [(name, kind, default.strip()) for name, kind, default in actual]
    assert actual == expected, ('Clerk field drift', model, actual)
for name, expected in REVIEWED_SHA256.items():
    assert hashlib.sha256(Path(name).read_bytes()).hexdigest() == expected, ('reviewed source changed', name)
print('PASS: writer sites, core consumers, Clerk fields and reviewed sources match baseline')
```

## Source index

[PBUI]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/app/(admin)/organizer/events/[slug]/projects/playbook-modal.tsx#L110
[RAUI]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/app/(admin)/organizer/events/[slug]/projects/[projectId]/reanchor-banner.tsx#L135
[BOARD]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/app/(admin)/organizer/events/[slug]/projects/[projectId]/project-board-manager.tsx#L369
[TIMELINE]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/app/(admin)/organizer/events/[slug]/projects/[projectId]/project-timeline.tsx#L116
[A]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/app/(admin)/organizer/events/[slug]/projects/actions.ts#L211
[M]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/app/(admin)/organizer/events/[slug]/projects/milestone-actions.ts#L36
[N]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/app/(admin)/organizer/events/[slug]/projects/task-collab-actions.ts#L46
[F]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/project-task-forms.ts#L139
[T]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/project-task-core.ts#L193
[C]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/project-collab-core.ts#L212
[G]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/project-milestone-core.ts#L16
[E]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/event-member.ts#L101
[K]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/mcp-acl.ts#L176
[AUTH]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/mcp-auth.ts#L150
[AUD]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/mcp-tools/_shared.ts#L130
[ACT]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/activity-write-server.ts#L129
[NAMES]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/activity-write.ts#L1
[NOTIFY]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/project-task-notifications.ts#L25
[MENTION]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/support/case-notifications-core.ts#L12
[S]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/prisma/schema.prisma#L4693
[SEED]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/scripts/seed-ai-space-jam.ts#L2177
[P]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/app/(admin)/organizer/events/[slug]/projects/playbook-actions.ts#L71
[PLAN]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/app/(admin)/organizer/events/[slug]/projects/plan-actions.ts#L217
[REM]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/inngest/project-task-reminders.ts#L102
[DRAWER]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/app/(admin)/organizer/events/[slug]/projects/[projectId]/task-drawer.tsx#L93
[MODAL]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/app/(admin)/organizer/events/[slug]/projects/[projectId]/milestone-modal.tsx#L31
[PANEL]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/app/(admin)/organizer/events/[slug]/projects/[projectId]/task-collab-panel.tsx#L57
[PAGE]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/app/(admin)/organizer/events/[slug]/projects/[projectId]/page.tsx#L50
[LOAD]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/project-loaders.ts#L1
[TOOLS]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/mcp-tools/projects.ts#L112
[REG]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/mcp-tools/registry.ts#L22
[SERVER]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/src/lib/mcp-server.ts#L1
[ACTORTEST]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/tests/unit/mcp-agent-actor.test.ts#L79
[READTEST]: https://github.com/The-AIE/Conference-OS/blob/044026a3392cab3d42469d4713b5ffef5d803c87/tests/unit/mcp-project-tools.test.ts#L1

| Citation | Exact file |
|---|---|
| [A] | `src/app/(admin)/organizer/events/[slug]/projects/actions.ts` |
| [M] | `src/app/(admin)/organizer/events/[slug]/projects/milestone-actions.ts` |
| [N] | `src/app/(admin)/organizer/events/[slug]/projects/task-collab-actions.ts` |
| [F] | `src/lib/project-task-forms.ts` |
| [T] | `src/lib/project-task-core.ts` |
| [C] | `src/lib/project-collab-core.ts` |
| [G] | `src/lib/project-milestone-core.ts` |
| [E] | `src/lib/event-member.ts` |
| [K] | `src/lib/mcp-acl.ts` |
| [AUTH] | `src/lib/mcp-auth.ts` |
| [AUD] | `src/lib/mcp-tools/_shared.ts` |
| [ACT] | `src/lib/activity-write-server.ts` |
| [NAMES] | `src/lib/activity-write.ts` |
| [NOTIFY] | `src/lib/project-task-notifications.ts` |
| [MENTION] | `src/lib/support/case-notifications-core.ts` |
| [S] | `prisma/schema.prisma` |
| [SEED] | `scripts/seed-ai-space-jam.ts` |
| [P] | `src/app/(admin)/organizer/events/[slug]/projects/playbook-actions.ts` |
| [PLAN] | `src/app/(admin)/organizer/events/[slug]/projects/plan-actions.ts` |
| [REM] | `src/inngest/project-task-reminders.ts` |
| [DRAWER] | `src/app/(admin)/organizer/events/[slug]/projects/[projectId]/task-drawer.tsx` |
| [MODAL] | `src/app/(admin)/organizer/events/[slug]/projects/[projectId]/milestone-modal.tsx` |
| [PANEL] | `src/app/(admin)/organizer/events/[slug]/projects/[projectId]/task-collab-panel.tsx` |
| [PAGE] | `src/app/(admin)/organizer/events/[slug]/projects/[projectId]/page.tsx` |
| [LOAD] | `src/lib/project-loaders.ts` |
| [TOOLS] | `src/lib/mcp-tools/projects.ts` |
| [REG] | `src/lib/mcp-tools/registry.ts` |
| [SERVER] | `src/lib/mcp-server.ts` |
| [ACTORTEST] | `tests/unit/mcp-agent-actor.test.ts` |
| [READTEST] | `tests/unit/mcp-project-tools.test.ts` |
| [PBUI] | `src/app/(admin)/organizer/events/[slug]/projects/playbook-modal.tsx` |
| [RAUI] | `src/app/(admin)/organizer/events/[slug]/projects/[projectId]/reanchor-banner.tsx` |
| [BOARD] | `src/app/(admin)/organizer/events/[slug]/projects/[projectId]/project-board-manager.tsx` |
| [TIMELINE] | `src/app/(admin)/organizer/events/[slug]/projects/[projectId]/project-timeline.tsx` |
