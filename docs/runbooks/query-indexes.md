# Runbook: Indexed list queries (B29 / #449)

Standing bar for 10k attendees / 200 sponsors / 300 speakers. Every new
**list** or **filter** query must ride an index — do not ship sequential scans
on event-scoped tables.

## Before you merge a list query

1. **Write the `where` first.** Prefer equality prefixes that match an existing
   `@@index` / `@@unique` (leftmost columns of a composite matter).
2. **If no index covers the filter, add one.** Additive `@@index([...])` only —
   never rename or reformat existing schema lines. Name affected models in your
   open PR body claim when touching `prisma/schema.prisma`.
3. **Ship a forward migration** under `prisma/migrations/` with matching
   `CREATE INDEX` statements so CI clean-replay stays green. Install-map and canonical production databases are never migrated during Vercel builds. Eligible nonproduction builds apply pending committed migrations only when the target host is not protected. Missing pending migration alone is logged and does not fail a protected production build. Non-additive drift and destructive SQL still fail. A Preview or Development build pointed at a protected host refuses. Production apply runs through the reviewed `production-migrate` workflow.
4. **Use deliberate `select` / `include`.** Load only columns the UI needs.
   Nested `include: { relation: true }` that pulls full rows is a bug on hot
   paths. Prefer `select: { id: true, …, relation: { select: { … } } }`.
5. **No accidental full-table joins.** Filter by `eventId` (or a unique token
   like `qrCode`) before joining. Cap with `take` / pagination (sibling issue
   under #70 covers UI pagination).
6. **Avoid N+1.** Never `for (row of rows) await prisma.*` on list paths.
   Batch with `where: { id: { in: ids } }` or a single nested `select`.

## Hot-path indexes (minimum bar)

| Model | Index / unique | Serves |
|---|---|---|
| `Registration` | `qrCode` **@unique** | Door check-in QR → O(1) |
| `Registration` | `(eventId, status)` | Organizer lists, messaging |
| `Registration` | `(eventId, ticketTypeId, status)` | Segment / ticket-class filters |
| `Registration` | `(eventId, email)`, `(email)` | Lookup, GDPR, search |
| `Registration` | `(eventId, checkInAt)` | Checked-in / not-checked-in filters |
| `Session` | `(eventId, trackId)` | Schedule by track |
| `Session` | `(eventId, isPublished)` | Speaker directory visibility |
| `Session` | `(eventId, startTime)` | Agenda time order |
| `SessionSignup` | `(registrationId, sessionId)`, `(registrationId, status)` | Personal agenda |
| `SessionSignup` | `(sessionId, status)` | Roster / capacity counts |
| `BroadcastRecipient` | `(broadcastId, status)` | Send status rollups |
| `DirectoryProfile` | `(eventId, visible)` | Public attendee directory listing |

Directory visibility for speakers also uses `Session.isPublished` (plus the
event schedule publish gate). Attendee directory cards use
`DirectoryProfile (eventId, visible)`.

## Neon pooled URL + Prisma connection limits

Vercel serverless opens many short-lived function instances. Use Neon's
**pooled** connection string (host contains `-pooler`, PgBouncer):

```bash
neonctl connection-string \
  --project-id <id> \
  --branch <name> \
  --database-name neondb \
  --pooled
```

Recommended URL query params (appended automatically by `src/lib/db.ts` when
missing on Neon / pooler / Vercel hosts):

| Param | Value | Why |
|---|---|---|
| `pgbouncer` | `true` | Prisma prepared-statement compatibility with PgBouncer transaction mode |
| `connection_limit` | `1` | One Postgres connection per PrismaClient / function instance |

`scripts/bootstrap.ts` expects `DATABASE_URL` to be a Neon **pooled** string.
Do not point serverless app traffic at a direct (non-pooler) Neon endpoint.

Migrations and long-running scripts may use a direct URL when needed; the
runtime app path always goes through `src/lib/db.ts`.

## Related

- Scale acceptance criteria: [`docs/runbooks/scale-acceptance-gate.md`](./scale-acceptance-gate.md)
- Load-test suite: #100
- Production schema apply: [DEPLOYMENT.md](../DEPLOYMENT.md)
- Schema change rules: [AGENTS.md](../../AGENTS.md)
