# SCHEMA-NOTES — Issue #322 (event hero + attendee organizations)

Additive-only Prisma changes for the public event hero redesign and
per-event attendee-organization logo marquee.

## Preference check — reuse vs new model

No existing model cleanly stores **curated, per-event, reorderable
organization logos independent of paid sponsors**:

| Candidate | Why not |
| --- | --- |
| `EventSponsor` / `Sponsor` | Paid/prospecting sponsor spine; public filter is COMMITTED+PAID; not the right place for “companies represented at this event.” |
| `Organization` (singleton) | Site-wide branding only, not per-event. |
| Homepage marquee (`company-logos.ts` + session speaker companies) | Homepage-only, hardcoded domain map (Clearbit dead); not organizer-editable per event. |
| `EventPageConfig` JSON | Could hold a blob, but loses queryability, ordering integrity, and a clear organizer CRUD surface. |

**Decision:** new model `EventAttendeeOrganization` (appended).

## Lines added to `prisma/schema.prisma`

### On `model Event` (new relation field only — appended after `navItems`)

```prisma
  /// #322: curated attendee-organization logos for the public hero marquee.
  attendeeOrganizations  EventAttendeeOrganization[]
```

- Additive back-relation; no existing Event column renamed, reordered, or reformatted beyond this append.

### New model (appended at end of file)

```prisma
model EventAttendeeOrganization {
  id           String   @id @default(cuid())
  eventId      String
  event        Event    @relation(fields: [eventId], references: [id], onDelete: Cascade)
  name         String
  logoUrl      String?
  displayOrder Int      @default(0)
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt

  @@index([eventId, displayOrder])
}
```

| Field | Why |
| --- | --- |
| `id` | Standard cuid PK. |
| `eventId` + FK cascade | Scoped to one event; deleting the event removes orgs. |
| `name` | Required label (alt text + text fallback when no logo). |
| `logoUrl` | Optional https image URL; null → text treatment in `CompanyMarquee`. |
| `displayOrder` | Organizer reorder (ascending). Default 0. |
| `createdAt` / `updatedAt` | Audit timestamps. |
| `@@index([eventId, displayOrder])` | Public page load ordered list. |

## Migration

`prisma/migrations/20260802180000_event_attendee_organization/migration.sql`

- `CREATE TABLE IF NOT EXISTS "EventAttendeeOrganization"`
- Composite index on `(eventId, displayOrder)`
- FK to `Event(id)` ON DELETE CASCADE, guarded for `duplicate_object`

No existing tables, columns, indexes, or enums are altered.

## Already present (no schema change)

- `EventPageConfig.heroHeadline` / `heroSubhead` — organizer headline override (issue #318).
- `Event.xHandle`, `linkedinUrl`, `websiteUrl` — moved from hero into the event footer (data only).
- `Event.ticketSaleOpen`, `cfpOpen`, `TicketType[]` — drive availability-conditional CTAs.
