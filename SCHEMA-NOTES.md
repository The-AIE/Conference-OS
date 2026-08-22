# SCHEMA-NOTES — #973 Playbook re-anchor provenance

Additive columns so re-anchor drift is an event-date change on
Playbook-generated rows, not a template revision or a same-titled manual
row.

## `Project.playbookAppliedAnchorAt` (`DateTime?`)

Event start the Playbook project was last **generated**, **shifted**, or
**baselined** against. Null on hand-built projects and on Playbook rows
created before this column. A null stored anchor is an unknown baseline,
not "the event date changed": first re-anchor evaluation (and apply)
stamps the current event start and tags uniquely-matched rows so later
evaluations use provenance, not title-matching. Keep does **not** write
this column — dates did not move. The baseline stamp writes it without
moving dates.

## `ProjectTask.playbookGenerated` / `ProjectMilestone.playbookGenerated`

`Boolean @default(false)`. Set `true` on rows created by
`createProjectFromPlaybookAction` and on uniquely-matched rows tagged by
the legacy baseline stamp. Manual tasks stay false. Once a stored anchor
exists (or any tagged row exists), re-anchor matching considers only
tagged rows.

## Migration

`prisma/migrations/20260820190000_playbook_reanchor_provenance_973/migration.sql`

`ADD COLUMN IF NOT EXISTS`; booleans `NOT NULL DEFAULT false`. No SQL
backfill — runtime baseline stamp on first evaluation closes the legacy
hole (false drift from a template revision; title-matching a same-titled
manual row).

---

# SCHEMA-NOTES — #791 MediaRegistration

Additive-only schema changes for Workstream G media credential applications.
Mirrored from `ScholarshipApplication` (status lifecycle, reviewer notes,
timestamps, event FK). Explicitly **no** MEDIA role, ACL change, Announcement
model, ticket inventory, affiliate quota, or registration conversion
(those belong to #792 / #793 / the cut Tier-C weight of #771).

## Event relation (append only)

```prisma
mediaRegistrations     MediaRegistration[]
```

- Back-relation for `MediaRegistration.eventId`.
- Appended after `navItems` so no existing Event field was renamed, reordered,
  or reformatted.
- Comment tags issue `#791`.

## Enum `MediaRegistrationStatus`

| Value | Meaning |
| --- | --- |
| `SUBMITTED` | Default on create. Awaiting organizer review. |
| `APPROVED` | Organizer approved (comped Registration conversion is #792). |
| `DENIED` | Organizer denied. |

Mirrors the useful core of `ScholarshipStatus` (`PENDING` / `APPROVED` /
`DENIED`) but uses `SUBMITTED` to match the product language in the issue AC
("Submitted → Approved / Denied"). Omits scholarship-only states
`CODE_SENT` and `REGISTERED`.

## Model `MediaRegistration`

| Field | Type | Why |
| --- | --- | --- |
| `id` | `String @id @default(cuid())` | Same primary-key pattern as `ScholarshipApplication`. |
| `eventId` + `event` | FK → `Event`, `onDelete: Cascade` | Same scoping as scholarships; deleting the event removes applications. |
| `firstName` / `lastName` | `String` | AC "name"; split like scholarships for admin table sort/search. |
| `email` | `String` | AC field; PII per #95 — admin-gated views only; never logged. |
| `outlet` | `String` | AC "outlet" (publication / network). Maps to scholarship's `organization` conceptually. |
| `roleTitle` | `String` | AC "role/title" at the outlet. |
| `portfolioUrl` | `String?` | AC "portfolio or masthead URL"; optional. |
| `coverageIntent` | `String` | AC "what they intend to cover". |
| `datesAttending` | `String` | AC "dates attending" as free text (no rigid date range — applicants state coverage windows differently). |
| `status` | `MediaRegistrationStatus @default(SUBMITTED)` | Lifecycle spine. |
| `reviewedBy` | `String?` | Clerk subject of the reviewer (same idea as scholarship `reviewedBy`). |
| `reviewNotes` | `String?` | Optional organizer notes on decide. |
| `createdAt` / `updatedAt` | timestamps | Same audit fields as `ScholarshipApplication`. |

### Indexes

- `[eventId, status]` — organizer queue filter by status.
- `[eventId, createdAt]` — newest-first queue default sort.
- `[eventId, email]` — search / future de-dupe checks without a full table scan.

### Intentionally omitted (out of scope)

- `registrationId` / ticket pool / affiliate org (approval → comped Registration is #792).
- Access token / resources page fields (#793).
- `mediaOpen` Event flag (AC does not require a close toggle; applications always accepted while the event exists).

## Migration

`prisma/migrations/20260803120000_media_registration/migration.sql`

Creates the enum, table, three indexes, and the Event FK with `ON DELETE CASCADE`.
No alters to existing tables beyond the new FK target (Event rows unchanged).
