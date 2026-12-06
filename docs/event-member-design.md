# EventMember design (#446)

## Decision: dual-model with a documented boundary (not a full migrate)

**Choice:** Keep `CfpReviewer` and introduce generic `EventMember`. Do **not**
delete or replace `CfpReviewer` in this change.

| Model | Owns | Does not own |
|---|---|---|
| **EventMember** | Event-scoped ACL roles: `OWNER` \| `ADMIN` \| `REVIEWER`. Route/nav guards and the event-member permission matrix. | CFP invite lifecycle strings (`INVITED` / `ACTIVE`), per-reviewer score identity quirks |
| **CfpReviewer** (#360) | CFP scoring assignment, invite/re-invite, soft-remove, auto-link `clerkUserId`, blind score rows | Generic membership for non-CFP roles |

### Why dual (not migrate-now)

1. **#360 is live.** Scoring, approval guards, and the `/reviewer` portal already
   key off `CfpReviewer`. A migrate-in-place would force a data backfill and
   widen the blast radius of this PR.
2. **Lifecycle differs.** CFP invites are email-first with `INVITED` → `ACTIVE`
   and soft `REMOVED`. Membership needs a stable role enum for ACL. Collapsing
   both into one row today muddies both jobs.
3. **Future merge path is clear.** Once multi-organizer UI exists, a follow-up
   can backfill `EventMember` from `CfpReviewer` and optionally treat
   `CfpReviewer` as a thin projection of `EventMember.role = REVIEWER`.

### Bridge (this PR)

- Adding a CFP reviewer also upserts an `EventMember` with `role = REVIEWER`.
- Soft-removing a CFP reviewer soft-removes a matching `EventMember` **only when
  its role is REVIEWER** (never demotes OWNER/ADMIN).
- `getEventCfpReviewerAccess` grants scoring when **either** a non-REMOVED
  `CfpReviewer` row **or** an ACTIVE `EventMember` with OWNER/ADMIN/REVIEWER
  matches the caller (Clerk admin still always allowed).
- Approval (`ACCEPTED` / `DECLINED` / waitlist) stays **admin-only** via
  `requireAdmin` — EventMember REVIEWER never unlocks status changes.

## Mapping to #69 / #233 / authorize() spine (#419 / PR #430)

- Global Clerk `UserRole` → `authorize(role, action)` + `PERMISSION_MATRIX`
  (site-wide portals). Unchanged.
- Event-scoped `EventMemberRole` → `authorizeEventMember(role, action)` +
  `EVENT_MEMBER_PERMISSION_MATRIX` in the **same** `src/lib/authz.ts` module.
  Same fail-closed rules (unknown role / unknown action → deny). **No second ACL
  library.**
- Resource context `{ type: "event", eventId }` is reserved for future
  multi-tenant checks (#4 deferred). Event membership is resolved in
  `src/lib/event-member.ts` then passed into `authorizeEventMember`.

### REVIEWER surface

| Action | REVIEWER | OWNER/ADMIN | Global Clerk admin |
|---|---|---|---|
| `reviewer:queue` / `cfp:review` | allow | allow | allow |
| `event:manage` / `organizer:view` / reports | deny | allow | allow |
| `cfp:approve` | deny | allow (matrix) | allow via requireAdmin |

Pure REVIEWER members who hit `/organizer/events/[slug]/*` outside CFP paths are
redirected to `/reviewer` (fail-closed). Nav for that access mode shows CFP only.

## Co-design notes

- **#445 (COI recusal)** builds on CFP scoring; it can continue to key off
  `CfpReviewer` / `reviewerClerkId`. EventMember is additive and does not change
  score row identity.
- **#30 (track chairs)** can later add track-scoped rows or a future role; this
  PR keeps the role enum extensible and route-guard patterns reusable.

## Out of scope (explicit)

- Multi-tenant Organization isolation (#4)
- Magic-link invite transport
- COI recusal
- Full CHECKIN_STAFF kiosk role (added later as `EventMember` `CHECKIN`, #531)
- MCP `reviewer` capability on API keys
- Mass rewrite of every `requireAdmin` call site to EventMember OWNER/ADMIN
  (OWNER/ADMIN matrix is ready; global Clerk admin remains the production
  organizer path until multi-organizer UI ships)
