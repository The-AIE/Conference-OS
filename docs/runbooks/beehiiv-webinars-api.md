# Beehiiv Webinars API surface (ConferenceOS)

**Issue:** #467 (foundation for #468 → #469 → #470 under EPIC #77 / B36)  
**Code:** `src/lib/esp/beehiiv-webinars.ts`  
**Virtual-session map:** `src/lib/esp/beehiiv-virtual-session-map.ts` + organizer virtual actions (#468)  
**Credentials:** env-gated `BEEHIIV_API_KEY` + `BEEHIIV_PUBLICATION_ID` (same as ESP)  
**Last audit:** 2026-07-23

## Why this exists

ConferenceOS already supports **Beehiiv Webinars** as a *manual URL* virtual-session
provider (`WebinarProvider.BEEHIIV`, issue #175). This module is the **API foundation**
so later work can create/link webinars, sync registrants, and pull attendance without
re-implementing HTTP auth or result shapes.

Community membership / channels / posts are **out of scope** here (see #21).

## Official Beehiiv API v2 — webinars?

**No public webinar endpoints** appear in Beehiiv’s developer surface as of the
2026-07-23 audit:

| Source | Finding |
|---|---|
| [developers.beehiiv.com/llms.txt](https://developers.beehiiv.com/llms.txt) | Full API index: publications, subscriptions, posts, segments, tiers, webhooks, etc. **No “webinar” resource.** |
| OpenAPI (`/openapi.json`, `/openapi.yaml`) | Same catalog; zero paths matching webinar / live session / registrant-for-webinar. |
| Product UI (All Things AI Live / Beehiiv Webinars) | Webinars exist as a product feature with registration pages; **programmatic control is not exposed on public API v2.** |

Implication for the All Things AI Live plan: webinars can still be run and linked
manually via registration/join URLs. Deep automation (create webinar, push
registrants, pull attendance/recording) **degrades** until Beehiiv ships those
routes (or grants a private/beta API).

## Capability matrix (default)

All operations default to **`supported: false`**. The client returns a typed
`not_supported` result and **does not** call the network for unsupported ops.
Provisional path templates follow Beehiiv’s publication-scoped REST style so we
can flip flags when endpoints land.

| Operation | HTTP | Provisional path | Default |
|---|---|---|---|
| `list_webinars` | `GET` | `/v2/publications/{publicationId}/webinars` | not_supported |
| `get_webinar` | `GET` | `/v2/publications/{publicationId}/webinars/{webinarId}` | not_supported |
| `create_webinar` | `POST` | `/v2/publications/{publicationId}/webinars` | not_supported |
| `update_webinar` | `PATCH` | `/v2/publications/{publicationId}/webinars/{webinarId}` | not_supported |
| `add_registrant` | `POST` | `/v2/publications/{publicationId}/webinars/{webinarId}/registrants` | not_supported |
| `list_registrants` | `GET` | `/v2/publications/{publicationId}/webinars/{webinarId}/registrants` | not_supported |
| `get_attendance` | `GET` | `/v2/publications/{publicationId}/webinars/{webinarId}/attendance` | not_supported |

Attendance / recording / metrics: **not** on public API v2. Recording stays
manual (`VirtualSession.recordingUrl`) until a supported path exists.

### Attendance pull job (#470)

Code: `src/lib/esp/beehiiv-attendance-sync.ts` + `src/inngest/beehiiv-attendance.ts`.

| Trigger | Behavior |
|---|---|
| Cron `*/15 * * * *` | LIVE / recently windowed `VirtualSession` rows with `provider = BEEHIIV` and `externalId` |
| Event `virtual-session/attendance.sync` | Single session (or batch); also enqueued when organizer sets status to LIVE/ENDED |

Writes (when API returns data):

- `VirtualRegistration.joinedAt` / `leftAt` / `watchTimeSeconds` (match by `externalId` then email)
- `VirtualSession.attendeeCount` / `peakConcurrent` / `avgWatchTime` / `recordingUrl`
- Status: optional `SCHEDULED → LIVE`; `→ ENDED` when Beehiiv reports ended or recording lands — **never** overwrites `CANCELLED`

**Limitation:** until `get_attendance` is `supported: true`, the job exits with
typed `not_supported` skips. Virtual-session pages keep working; organizers
enter recording/metrics manually. Last-sync UI uses `VirtualSession.updatedAt`
(bumped when a metrics write succeeds).

Depends on #468 (`externalId` link). Registrant identity enrichment is #469.

## Env + security

| Env var | Role |
|---|---|
| `BEEHIIV_API_KEY` | Bearer token (deployment-managed only) |
| `BEEHIIV_PUBLICATION_ID` | Publication scope for paths |

Rules (aligned with `beehiiv-connection.ts`):

- Never accept, return, persist, display, or log the API key value.
- Status is only `connected | not_configured | error`.
- Missing credentials → every method returns `{ status: "not_configured", ... }`
  without throwing (honors “only DATABASE_URL required; every integration degrades”).

## Client usage

```ts
import { createBeehiivWebinarsClient } from "@/lib/esp/beehiiv-webinars";

const client = createBeehiivWebinarsClient();
const result = await client.listWebinars();

if (result.status === "not_configured") {
  // degrade: manual URL provider still works
}
if (result.status === "not_supported") {
  // public API has no webinar resource yet
}
if (result.status === "ok") {
  // result.data: BeehiivWebinar[]
}
```

Tests may override capabilities and inject `fetchImpl` to exercise the HTTP
layer without waiting on Beehiiv’s roadmap.

## Registrant sync (#469)

Bidirectional `VirtualRegistration` ↔ Beehiiv webinar registrants:

| Path | Module | Trigger |
|---|---|---|
| COS → Beehiiv push | `src/lib/esp/webinar-registrant-sync.ts` + Inngest `webinar-registrant-beehiiv-push` | Public virtual-session register; confirmed event registration with `TicketType.isVirtual` (auto-enroll) |
| Beehiiv → COS pull | same + Inngest `webinar-registrant-beehiiv-reconcile` / daily cron 14:00 UTC | Event or cron |

**Guards:** `provider === BEEHIIV`, `VirtualSession.externalId` set, Beehiiv env configured.

**Consent (B8):** push skips when `canSend(email, email, event_updates)` is false.

**Fill-empty (pull):** COS-owned name/attendance fields are not overwritten when set; `externalId` + `espSynced` update from Beehiiv.

**Visibility:** `EspSync` rows with `recordType = VIRTUAL_REGISTRATION` (SUCCESS / FAILED / SKIPPED). User-facing register paths never 500 on Beehiiv failure (queue + EspSync).

### Known limitations

**`VirtualRegistration` uniqueness under concurrency.** There is no unique
constraint on `(virtualSessionId, email)`. Auto-enroll (confirmed registration
with `TicketType.isVirtual`) and the daily Beehiiv → COS reconcile both use
read-then-create; concurrent paths for the same session + email can insert
duplicate rows. Mitigate in a follow-up: additive
`@@unique([virtualSessionId, email])` plus upsert on both creation paths
(#578). Schema change must go through the single schema claimant (not this
PR / #469).

## Re-audit checklist (when enabling ops)

1. Confirm path + method on [developers.beehiiv.com](https://developers.beehiiv.com/).
2. Flip `supported: true` on the matching entry in
   `BEEHIIV_WEBINARS_API_CAPABILITIES` (or ship a config override).
3. Adjust DTO mappers if field names differ from the provisional snake_case.
4. Extend unit tests for the new happy path; keep not_configured coverage.
5. Unblock #469 (registrant sync) and #470 (attendance) as each capability
   becomes real. Virtual-session create/link UI (#468) already calls
   `createWebinar` / `getWebinar` and degrades to manual URLs + `externalId`
   when operations return `not_supported` or `not_configured`.
