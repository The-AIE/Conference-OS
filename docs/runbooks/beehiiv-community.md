# Beehiiv Community integration (ConferenceOS)

**Issue:** #21  
**Code:** `src/lib/esp/beehiiv-community*.ts`, `src/inngest/beehiiv-community-invite.ts`  
**Storage:** `EventIntegration` with `integrationId = beehiiv_community` (no new schema)  
**Credentials:** env-gated `BEEHIIV_API_KEY` (+ publication id from config or `BEEHIIV_PUBLICATION_ID`)  
**Feature flag:** `Event.features.community` (product exposure)

## What shipped

| Surface | Behavior |
|---|---|
| Integrations inventory | Configure non-secret community settings; enable toggle |
| Invite pipeline | On confirmed registration → Inngest `beehiiv/community.invite` → `create_community_invite` (idempotent DomainEvent) |
| Broadcast composer | “Also post to community” → `save_community_post` |
| Public `/events/[slug]/community` | Latest-posts strip + deep link; behind `community` flag + integration enabled |
| Session pages | “Discuss in the community” link when configured |
| Events tab | Default `deep_link` (our site canonical); optional `luma` + `lumaCalendarUrl` |

## Env + security

| Env var | Role |
|---|---|
| `BEEHIIV_API_KEY` | Bearer token (deployment-managed only; never in EventIntegration.config) |
| `BEEHIIV_PUBLICATION_ID` | Fallback publication when per-event `publicationId` is blank |

When `BEEHIIV_API_KEY` is unset every community API call returns typed `not_configured` **without network** (no-op).

## API capability note

Official Beehiiv API v2 OpenAPI (developers.beehiiv.com, audited 2026-07-23) does **not** list community invite/channel/post REST resources. Community is product + MCP-native (`create_community_invite`, `list_community_posts`, `save_community_post`, …).

This client documents provisional publication-scoped paths and defaults the capability matrix to **`supported: false`**. Callers degrade cleanly (`not_supported` skip). Flip capabilities in tests or when Beehiiv ships public routes — no re-architecture required.

## Config fields (EventIntegration.config)

| Key | Purpose |
|---|---|
| `publicationId` | Beehiiv publication (`pub_…`) |
| `communityUrl` | Public community URL |
| `inviteOnRegistration` | `true` / `false` |
| `segmentId` | Invite source segment |
| `channelId` | Default channel for broadcast posts |
| `sessionDiscussBaseUrl` | Base for session discuss links |
| `eventsTabMode` | `deep_link` (default) or `luma` |
| `lumaCalendarUrl` | Luma calendar when mode is luma |
| `codeOfConductUrl` | Linked in invite / onboarding |

## Moderation split

- **Beehiiv** moderates the community product (posts, DMs, member roles).
- **ConferenceOS** keeps floor/incident reporting on existing CoC rails (`incident_reporting`, moderation gate on broadcasts).
- Link CoC via `codeOfConductUrl` in community onboarding/invite copy.

## Operator checklist

1. Create the community in Beehiiv (Community → Create) for the publication.
2. Set design + channels (General, Announcements, event-named channel).
3. Set `BEEHIIV_API_KEY` (and publication id) in the deployment environment.
4. On the event: Integrations → Beehiiv Community → enable + fill config.
5. Turn on product flag `features.community` for the event.
6. Confirm free + paid registration paths enqueue invites when `inviteOnRegistration=true`.
