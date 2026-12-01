/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { sourceHasMarker } from '@/lib/route-auth-inventory';

// Exact routes only. New handlers must call the shared access check or be reviewed here.
export const EVENT_API_ACCESS_EXCEPTIONS: Record<string, string> = {
  "src/app/api/admin/reviews/[id]/route.ts": "Authenticated admin route; no anonymous content.",
  "src/app/api/admin/sessions/[sessionId]/suggest-images/route.ts": "Authenticated admin route; no anonymous content.",
  "src/app/api/booth/leads/route.ts": "Booth staff capability authorizes lead ingestion; no anonymous event content.",
  "src/app/api/checkout/group/route.ts": "Group order capability authorizes this checkout.",
  "src/app/api/checkout/route.ts": "Middleware resolves eventSlug; registration ownership is additionally checked by the handler.",
  "src/app/api/docs/route.ts": "Static API documentation; no event records.",
  "src/app/api/events/[eventSlug]/banner/route.ts": "Middleware resolves the path slug before returning banner bytes.",
  "src/app/api/events/[eventSlug]/media/resources/[accessToken]/download/route.ts": "Middleware resolves the path slug; the handler additionally validates the resource capability.",
  "src/app/api/events/[eventSlug]/notify/route.ts": "Middleware resolves the path slug before interest writes.",
  "src/app/api/events/[eventSlug]/tickets/validate-discount/route.ts": "Middleware resolves the path slug before discount data.",
  "src/app/api/health/rate-limit/route.ts": "Service health only; no event records.",
  "src/app/api/health/route.ts": "Service health only; no event records.",
  "src/app/api/inbound-email/route.ts": "Signature-verified provider webhook.",
  "src/app/api/inngest/route.ts": "Inngest signed job transport, not anonymous event content.",
  "src/app/api/integrations/google-ads/callback/route.ts": "Signed OAuth state binds callback to the authorized organizer flow.",
  "src/app/api/integrations/google-ads/connect/route.ts": "Authenticated admin integration management.",
  "src/app/api/integrations/google-ads/disconnect/route.ts": "Authenticated admin integration management.",
  "src/app/api/integrations/linkedin/callback/route.ts": "Signed OAuth state binds callback to the authorized organizer flow.",
  "src/app/api/integrations/linkedin/connect/route.ts": "Authenticated admin integration management.",
  "src/app/api/integrations/linkedin/disconnect/route.ts": "Authenticated admin integration management.",
  "src/app/api/integrations/meta/callback/route.ts": "Signed OAuth state binds callback to the authorized organizer flow.",
  "src/app/api/integrations/meta/connect/route.ts": "Authenticated admin integration management.",
  "src/app/api/integrations/meta/disconnect/route.ts": "Authenticated admin integration management.",
  "src/app/api/invoices/[token]/pdf/route.ts": "Invoice capability authorizes this document.",
  "src/app/api/mcp/route.ts": "MCP authenticates API key or identity and enforces operation permissions.",
  "src/app/api/meetup/member-sync/route.ts": "Cron secret or admin authorization.",
  "src/app/api/meetup/recordings-sync/route.ts": "Cron secret or admin authorization.",
  "src/app/api/meetup/sync/route.ts": "Cron secret or admin authorization.",
  "src/app/api/oauth/authorize/route.ts": "Authenticated consent flow; no anonymous event content.",
  "src/app/api/oauth/register/route.ts": "OAuth client registration; no event content.",
  "src/app/api/oauth/token/route.ts": "OAuth credential exchange; no event content.",
  "src/app/api/og/quote-card/route.tsx": "Middleware resolves eventSlug; data lookup also binds quoteId to that event.",
  "src/app/api/og/speaker-card/route.tsx": "Middleware resolves eventSlug; data lookup also binds sessionId to that event.",
  "src/app/api/profile/meetup/route.ts": "Authenticated user profile only.",
  "src/app/api/profile/route.ts": "Authenticated user profile only.",
  "src/app/api/public/brand/route.ts": "Middleware resolves slug when present; omitted slug returns organization branding only.",
  "src/app/api/public/bug-reports/route.ts": "Write-only bug report intake; no event content is returned.",
  "src/app/api/public/contact/route.ts": "Write-only featured-event support intake; no event content is returned.",
  "src/app/api/public/custom-domain/route.ts": "Routing bootstrap returns host/slug/status only; mapped content is gated separately.",
  "src/app/api/public/embed-access/route.ts": "Embed capability returns framing policy only, not event content.",
  "src/app/api/public/next-event/route.ts": "Site-wide listing takes no event identifier; publication/visibility filtering belongs to #560.",
  "src/app/api/public/not-found/route.ts": "Write-only missing-page telemetry; no event content is returned.",
  "src/app/api/public/quote-card-data/route.ts": "Middleware resolves eventSlug; query binds quoteId to that event.",
  "src/app/api/public/report-problem/route.ts": "Write-only problem intake; no event content is returned.",
  "src/app/api/push/subscribe/route.ts": "Signed-in identity or preference capability authorizes subscription management.",
  "src/app/api/push/vapid-key/route.ts": "Public push configuration; no event records.",
  "src/app/api/status/route.ts": "Service status only; no event records.",
  "src/app/api/subscribe/route.ts": "Write-only newsletter opt-in; no event content is returned.",
  "src/app/api/support/csat/[token]/route.ts": "CSAT capability authorizes feedback submission.",
  "src/app/api/track/route.ts": "Write-only analytics ingestion; empty 204 response.",
  "src/app/api/uploadthing/route.ts": "Upload router delegates authenticated upload policy; no event content response.",
  "src/app/api/v1/events/[slug]/checkin/route.ts": "Scoped API key authorization; no anonymous content.",
  "src/app/api/v1/events/[slug]/faq/route.ts": "Scoped API key authorization; no anonymous content.",
  "src/app/api/v1/events/[slug]/registrations/route.ts": "Scoped API key authorization; no anonymous content.",
  "src/app/api/v1/events/[slug]/rooms/route.ts": "Scoped API key authorization; no anonymous content.",
  "src/app/api/v1/events/[slug]/route.ts": "Scoped API key authorization; no anonymous content.",
  "src/app/api/v1/events/[slug]/scholarships/route.ts": "Scoped API key authorization; no anonymous content.",
  "src/app/api/v1/events/[slug]/stats/route.ts": "Scoped API key authorization; no anonymous content.",
  "src/app/api/v1/events/route.ts": "Scoped API key authorization; no anonymous content.",
  "src/app/api/webhooks/resend/route.ts": "Signature-verified provider webhook.",
  "src/app/api/webhooks/stripe/route.ts": "Signature-verified provider webhook.",
  "src/app/api/webhooks/twilio/sms/route.ts": "Signature-verified provider webhook.",
};

export function eventApiAccessViolations(sources: Record<string, string>, exceptions = EVENT_API_ACCESS_EXCEPTIONS): string[] {
  return Object.keys(sources).filter((path) =>
    !sourceHasMarker(sources[path], { text: 'requirePublicEventAccess', call: true }) &&
    !Object.hasOwn(exceptions, path)
  );
}
