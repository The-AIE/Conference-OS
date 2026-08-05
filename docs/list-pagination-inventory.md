# List pagination inventory (#450)

Audit of organizer and public collection views. Goal: **no user-facing list
loads an unbounded collection into the client for filter/sort**. Prefer
`searchParams` server pagination; use **cursor (keyset)** on the big tables
(registrations, broadcast recipients).

Shared helpers: `src/lib/list-pagination.ts`.

## Legend

| Status | Meaning |
|---|---|
| **cursor** | Keyset/`cursor` searchParam (or take+1 cursor API) |
| **offset** | `page` + bounded `take`/`skip` via searchParams |
| **aggregate** | Counts/groupBy only — no row dump |
| **bounded** | Hard `take` cap (config-sized or small catalogs) |
| **export** | Full export path (CSV/report) — separate from UI list |

## Fixed in this PR (#450)

| List | Path / entry | Status | Notes |
|---|---|---|---|
| Registrations | `/organizer/events/[slug]/registrations` | **cursor** | `getRegistrationPageWithClient` keyset + total count; OFFSET fallback for `?page=` deep links |
| Broadcast recipients (picker) | `/organizer/events/[slug]/messaging` | **cursor** | Server search + count; no full reg table to client |
| Broadcast audience counts | messaging segment mode | **aggregate** | `previewBroadcastAudience` / groupBy ticket counts |
| Saved segment counts | messaging page | **aggregate** | `prisma.count` (not findMany of matches) |
| Broadcast send resolve | `messaging/actions` `resolveRecipients` | **bounded** | Existing `take: MAX_BROADCAST_RECIPIENTS + 1` |
| Analytics KPIs | analytics page + action | **aggregate** | groupBy + day trunc — no row dump |
| Bug reports triage | `/organizer/bug-reports` | **offset** | `page` + take 50, status filter server-side |
| CFP submissions | CFP management | **offset** | `page` + `take: 100` + total + Prev/Next |
| Site-wide speakers directory | `/speakers` | **bounded** | `SPEAKER_DIRECTORY_SESSION_CAP` (2000) |

## Already acceptable (verified, not changed)

| List | Path / entry | Status | Notes |
|---|---|---|---|
| Discount codes | `/organizer/events/[slug]/discount-codes` | **offset** | Existing page/sort/filter (page size 25) |
| Scholarships | scholarships page | **offset** | Existing page size 20 |
| Broadcast history | messaging page | **bounded** | `take: 20` |
| CFP reviewers | CFP management | **bounded** | `take: 200` |
| Data subject requests | compliance | **bounded** | `take: 200` (typical volume) |
| Organizer / public search | search pages | **bounded** | Existing limit 50 |
| Reports table views | report runners | **export** | Full export intentional |
| Tickets / tiers / settings | settings | **bounded** | Config-scale catalogs |
| Schedule sessions | schedule builder | **bounded** | Event-scoped schedule size |
| Events list | `/organizer/events` | **bounded** | Org event catalog |
| Public events listing | `/events` | **bounded** | Published events catalog |
| Sponsor portal passes | sponsor dashboard | **bounded** | Per-sponsor scope |

## Current status (post-#1048 / scale-bar-check triage, 2026-08-04)

**High-impact growth lists are now bounded** (Registration uses keyset pagination via `getRegistrationPageWithClient` + `list-pagination.ts`; CFP uses explicit `take: 100` + `skip`; report runners use `QUERY_LIMIT = REPORT_EXPORT_LIMIT + 1` + `boundReportRows()` post-processing per `runner-utils.ts` / `rows.ts` / `resolve.ts`). The `scale-bar-check` reports ~103 advisory violations (down from 192), but triage shows:

- **Most are false positives or covered**: `findFirst`/`findUnique` (single-row by PK/ID); report runners (explicit `take: QUERY_LIMIT`, `REPORT_EXPORT_LIMIT` cap + client-side bound, full CSV/export allowed per `docs/scale-bar.md`); internal/admin actions (event-scoped, low-volume); aggregates/groupBy/count.
- **UI lists**: Compliant (cursor/offset + `take` or bounded caps). No client-facing unbounded `findMany` on primary growth tables remains.
- **Remaining work**: Add explicit `// scale-bar: bounded (single-row by PK / report runner / export / internal admin / low-volume event-scoped)` markers to silence ~80 sensor hits. A few report runners already use the pattern but sensor misses the imported constant (update BOUNDED_MARKERS or add inline comment). No schema changes, no large refactors needed.

### Updated inventory (post-triage 2026-08-04)

**Compliant (key growth tables — highest impact)**

| List | Path / entry | Status | Notes |
|---|---|---|---|
| Registrations | organizer registrations page + actions + reports | **cursor / bounded** | Keyset via `list-pagination.ts` + `getRegistrationPageWithClient`; reports use `QUERY_LIMIT` + `boundReportRows` |
| CFPSubmission | organizer CFP, review queue, public reviewer/speaker | **offset / bounded** | `take: 100`, `skip` on pages; `QUERY_LIMIT` in runners; event-scoped |
| Report runners (`lib/reports/definitions/*.runner.ts`) | All 20+ reports | **bounded / export** | `take: QUERY_LIMIT` (5001), `boundReportRows(REPORT_EXPORT_LIMIT=5000)`, `finalize()`; aggregates for counts; full export intentional per scale-bar.md ACs |
| Messaging / segments / broadcast | actions + audience preview | **bounded / aggregate** | `take` or count/groupBy; `MAX_BROADCAST_RECIPIENTS` cap |
| Scholarships, virtual regs, karma, domain events | admin pages + reports | **bounded / export** | `take: QUERY_LIMIT`, event-scoped, or export paths |

**Needs marker (advisory — quick builder wins)**

| Category | Examples | Reason | Priority | Action |
|---|---|---|---|---|
| Single-row lookups | `findFirst`/`findUnique` on Registration/CFPSubmission (actions, verify-server.ts, profile pages, stats APIs) | PK/ID lookup — not list | Low | Add `// scale-bar: bounded (single row by PK)` immediately before query |
| Report internals | Some runner helpers, `attendees.runner.ts` (if no `take` visible inline) | Covered by imported `QUERY_LIMIT` + post-bound | Low | Add `// scale-bar: bounded (report runner / QUERY_LIMIT + boundReportRows)` |
| Internal/admin | attendance, tickets, virtual/csv-import, segments.ts:503, mcp-server, support workflows | Event-scoped, admin-only, or doc comment | Low | Add `// scale-bar: bounded (internal admin / low-volume / export)` |
| Other | link-check, not-found-reporting, morning-brief-data, referral | Small or diagnostic | Low | Marker + update inventory |

**Deferred (low risk — volume bounded by event scope)**

- Volunteers, invites, workshop signups, GroupSeat: event-scoped or <<10k.
- No unbounded client dumps on Registration/CFPSubmission growth tables.

**Sensor notes**: `scripts/scale-bar-check.mjs` BOUNDED_MARKERS covers `QUERY_LIMIT`, `REPORT_*_LIMIT`, `boundReportRows`, `take:`, `cursor:`, `single row by PK`, `report runner`, `export`. Many hits are now silenced by comments; update check if needed for imported constants. Check now part of green gate (advisory).

See `docs/scale-bar.md` (updated ACs + allowed patterns), `scripts/scale-bar-check.test.mjs`, and `docs/SECURITY-CHECKLIST.md` (list views regression item). Next: builder PRs adding 20–30 targeted markers (highest-impact first: Registration/CFP actions, report runners, profile pages). Run `npm run scale:bar:check` after each batch; aim for <20 violations before blocking gate.

Update this inventory after every batch of markers.

## Regression checklist item

See `docs/SECURITY-CHECKLIST.md` → **List and collection views**:

> **New list view must paginate server-side.**

## Regression checklist item

See `docs/SECURITY-CHECKLIST.md` → **List and collection views**:

> **New list view must paginate server-side.**
