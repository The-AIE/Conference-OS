# HTTP API inventory

Complete list of route handlers under `src/app/api`.  
**Authoritative catalog:** `src/lib/api-surface.ts`  
**Live JSON:** `GET /api/docs?manifest=api`  
**OpenAPI:** `GET /api/docs?manifest=openapi`

If this page and the catalog disagree, fix this page. If the catalog and a
`route.ts` disagree, fix the catalog (and the handler if needed).

Audience legend:

| Audience | Meaning |
|---|---|
| `public_v1` | Versioned machine REST |
| `public` | Product/public helpers |
| `webhook` | Provider-signed inbound |
| `session` | Clerk session / admin UI |
| `platform` | Cron, Inngest, OAuth plumbing |
| `mcp` | MCP JSON-RPC |

## Routes

| Methods | Path | Audience | Auth (primary) | Source |
|---|---|---|---|---|
| PATCH, DELETE | `/api/admin/reviews/{id}` | session | clerk_admin | `src/app/api/admin/reviews/[id]/route.ts` |
| POST | `/api/admin/sessions/{sessionId}/suggest-images` | session | clerk_admin | `src/app/api/admin/sessions/[sessionId]/suggest-images/route.ts` |
| GET | `/api/checkout` | public | rate_limited_public | `src/app/api/checkout/route.ts` |
| GET | `/api/checkout/group` | public | rate_limited_public | `src/app/api/checkout/group/route.ts` |
| GET | `/api/comms/ticklers` | platform | cron_secret (501 stub) | `src/app/api/comms/ticklers/route.ts` |
| GET | `/api/docs` | public | none | `src/app/api/docs/route.ts` |
| POST | `/api/events/{eventSlug}/notify` | public | rate_limited_public | `src/app/api/events/[eventSlug]/notify/route.ts` |
| GET | `/api/events/{eventSlug}/tickets/validate-discount` | public | rate_limited_public | `src/app/api/events/[eventSlug]/tickets/validate-discount/route.ts` |
| GET, HEAD | `/api/health` | public | none | `src/app/api/health/route.ts` |
| GET, POST, PUT | `/api/inngest` | platform | inngest | `src/app/api/inngest/route.ts` |
| GET | `/api/integrations/google-ads/callback` | platform | clerk_session | `src/app/api/integrations/google-ads/callback/route.ts` |
| GET | `/api/integrations/google-ads/connect` | platform | clerk_session | `src/app/api/integrations/google-ads/connect/route.ts` |
| POST, GET | `/api/integrations/google-ads/disconnect` | platform | clerk_session | `src/app/api/integrations/google-ads/disconnect/route.ts` |
| GET | `/api/integrations/linkedin/callback` | platform | clerk_session | `src/app/api/integrations/linkedin/callback/route.ts` |
| GET | `/api/integrations/linkedin/connect` | platform | clerk_session | `src/app/api/integrations/linkedin/connect/route.ts` |
| POST, GET | `/api/integrations/linkedin/disconnect` | platform | clerk_session | `src/app/api/integrations/linkedin/disconnect/route.ts` |
| GET | `/api/integrations/meta/callback` | platform | clerk_session | `src/app/api/integrations/meta/callback/route.ts` |
| GET | `/api/integrations/meta/connect` | platform | clerk_session | `src/app/api/integrations/meta/connect/route.ts` |
| POST, GET | `/api/integrations/meta/disconnect` | platform | clerk_session | `src/app/api/integrations/meta/disconnect/route.ts` |
| GET | `/api/invoices/{token}/pdf` | public | invoice_token | `src/app/api/invoices/[token]/pdf/route.ts` |
| POST, GET | `/api/mcp` | mcp | mcp_dual / none (GET) | `src/app/api/mcp/route.ts` |
| POST, GET | `/api/meetup/recordings-sync` | platform | cron_or_admin | `src/app/api/meetup/recordings-sync/route.ts` |
| POST, GET | `/api/meetup/sync` | platform | cron_or_admin | `src/app/api/meetup/sync/route.ts` |
| GET | `/api/og/quote-card` | public | none | `src/app/api/og/quote-card/route.tsx` |
| GET | `/api/og/speaker-card` | public | none | `src/app/api/og/speaker-card/route.tsx` |
| GET, PUT | `/api/profile` | session | clerk_session | `src/app/api/profile/route.ts` |
| GET | `/api/public/brand` | public | none | `src/app/api/public/brand/route.ts` |
| GET | `/api/public/custom-domain` | public | none | `src/app/api/public/custom-domain/route.ts` |
| GET | `/api/public/embed-access` | public | none | `src/app/api/public/embed-access/route.ts` |
| GET | `/api/public/next-event` | public | none | `src/app/api/public/next-event/route.ts` |
| POST | `/api/public/not-found` | public | rate_limited_public | `src/app/api/public/not-found/route.ts` |
| GET | `/api/public/quote-card-data` | public | none | `src/app/api/public/quote-card-data/route.ts` |
| GET | `/api/public/session-card-data` | public | none | `src/app/api/public/session-card-data/route.ts` |
| POST, DELETE | `/api/push/subscribe` | public | rate_limited_public | `src/app/api/push/subscribe/route.ts` |
| GET | `/api/push/vapid-key` | public | none | `src/app/api/push/vapid-key/route.ts` |
| GET, HEAD | `/api/status` | public | none | `src/app/api/status/route.ts` |
| POST | `/api/subscribe` | public | rate_limited_public | `src/app/api/subscribe/route.ts` |
| POST | `/api/support/chat` | public | rate_limited_public | `src/app/api/support/chat/route.ts` |
| GET | `/api/support/csat/{token}` | public | rate_limited_public | `src/app/api/support/csat/[token]/route.ts` |
| POST | `/api/support/csat/{token}` | public | rate_limited_public | `src/app/api/support/csat/[token]/route.ts` |
| POST | `/api/track` | public | rate_limited_public | `src/app/api/track/route.ts` |
| GET, POST | `/api/v1/events` | public_v1 | api_key | `src/app/api/v1/events/route.ts` |
| GET, PATCH | `/api/v1/events/{slug}` | public_v1 | api_key | `src/app/api/v1/events/[slug]/route.ts` |
| POST, GET | `/api/v1/events/{slug}/checkin` | public_v1 | api_key_or_checkin_session / api_key | `src/app/api/v1/events/[slug]/checkin/route.ts` |
| GET, POST | `/api/v1/events/{slug}/faq` | public_v1 | api_key | `src/app/api/v1/events/[slug]/faq/route.ts` |
| GET, POST | `/api/v1/events/{slug}/registrations` | public_v1 | api_key | `src/app/api/v1/events/[slug]/registrations/route.ts` |
| GET, POST | `/api/v1/events/{slug}/rooms` | public_v1 | api_key | `src/app/api/v1/events/[slug]/rooms/route.ts` |
| GET, POST | `/api/v1/events/{slug}/scholarships` | public_v1 | api_key | `src/app/api/v1/events/[slug]/scholarships/route.ts` |
| GET, POST | `/api/v1/events/{slug}/sessions/{id}/reviews` | public_v1 | none / rate_limited_public | `src/app/api/v1/events/[slug]/sessions/[id]/reviews/route.ts` |
| GET | `/api/v1/events/{slug}/stats` | public_v1 | api_key | `src/app/api/v1/events/[slug]/stats/route.ts` |
| POST, GET | `/api/webhooks/resend` | webhook | resend_signature / none | `src/app/api/webhooks/resend/route.ts` |
| POST | `/api/webhooks/stripe` | webhook | stripe_signature | `src/app/api/webhooks/stripe/route.ts` |
| POST, GET | `/api/webhooks/twilio/sms` | webhook | twilio_signature / none | `src/app/api/webhooks/twilio/sms/route.ts` |

**Route count:** 52 (must match `API_SURFACE.length` and the number of
`route.ts` / `route.tsx` files under `src/app/api`).

## Does not exist

Do not document or integrate against:

- `/api/v1/events/{slug}/sessions` (list/create schedule via REST)
- `/api/v1/events/{slug}/cfp`
- `/api/v1/events/{slug}/sponsors`
- `/api/v1/events/{slug}/speakers`
- `/api/v1/events/{slug}/comms`
- `/api/v1/events/{slug}/reports`
- `/api/comms/schedule`
- `/api/reports/daily`
- `/organizer/api-docs` (use OpenAPI + `docs/api/`; MCP UI is `/organizer/docs`)

See `NONEXISTENT_V1_PATHS` in `src/lib/api-surface.ts`.
