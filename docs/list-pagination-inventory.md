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

## Found but not fully fixed (follow-ups)

These remain bounded or partially client-filtered; promote when volume warrants.
Documented so they are not silently dropped:

| List | Path / entry | Status | Why deferred |
|---|---|---|---|
| CFP client status/search | CFP management client | **partial** | Server pages by createdAt; status/search still filter the loaded page only — push filters to searchParams next |
| CFP review queue | `/cfp/review` | **bounded** | Event-scoped; page if large CFPs grow past ~100 |
| Volunteers roster | volunteers pages | **bounded** | Prefer offset when growth warrants |
| Invite list members | invite lists | **bounded** | Prefer offset when growth warrants |
| Event reviews moderation | conference reviews | **bounded** | Prefer offset |
| Session signups / waitlist | workshop materials | **bounded** | Prefer offset |
| Orders / group orders | ticketing (if separate list) | **partial** | Registrations list covers primary attendee volume; dedicated orders grid if added later must paginate |
| Report *preview* grids | in-app report UI | **export**/partial | Full CSV export OK; any interactive preview table should page |

## Regression checklist item

See `docs/SECURITY-CHECKLIST.md` → **List and collection views**:

> **New list view must paginate server-side.**
