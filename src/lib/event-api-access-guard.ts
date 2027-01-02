/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { EVENT_CAPABILITY_ROUTES } from '@/lib/event-access';
import { sourceHasMarker } from '@/lib/route-auth-inventory';
// Exact routes only; the inventory test exercises each middleware entry. New handlers need a shared check or an exact entry.
export const EVENT_API_MIDDLEWARE_ROUTES: Record<string, string> = {
  "src/app/api/checkout/group/route.ts": "/api/checkout/group?eventSlug=gated",
  "src/app/api/checkout/route.ts": "/api/checkout?eventSlug=gated",
  "src/app/api/events/[eventSlug]/banner/route.ts": "/api/events/gated/banner",
  "src/app/api/events/[eventSlug]/media/resources/[accessToken]/download/route.ts": "/api/events/gated/media/resources/resource/download",
  "src/app/api/events/[eventSlug]/notify/route.ts": "/api/events/gated/notify",
  "src/app/api/events/[eventSlug]/tickets/validate-discount/route.ts": "/api/events/gated/tickets/validate-discount",
  "src/app/api/og/quote-card/route.tsx": "/api/og/quote-card?eventSlug=gated",
  "src/app/api/og/speaker-card/route.tsx": "/api/og/speaker-card?eventSlug=gated",
  "src/app/api/public/brand/route.ts": "/api/public/brand?slug=gated",
  "src/app/api/public/quote-card-data/route.ts": "/api/public/quote-card-data?eventSlug=gated",
};
export const EVENT_API_ACCESS_EXCEPTIONS: Record<string, string> = Object.fromEntries(Object.entries({
  "Authenticated admin route; no anonymous content.": ['src/app/api/admin/reviews/[id]/route.ts', 'src/app/api/admin/sessions/[sessionId]/suggest-images/route.ts'],
  "Booth staff capability authorizes lead ingestion; no anonymous event content.": ['src/app/api/booth/leads/route.ts'],
  "Static API documentation; no event records.": ['src/app/api/docs/route.ts'],
  "Service health only; no event records.": ['src/app/api/health/rate-limit/route.ts', 'src/app/api/health/route.ts'],
  "Signature-verified provider webhook.": [    'src/app/api/inbound-email/route.ts', 'src/app/api/webhooks/resend/route.ts', 'src/app/api/webhooks/stripe/route.ts',
    'src/app/api/webhooks/twilio/sms/route.ts', ],
  "Inngest signed job transport, not anonymous event content.": ['src/app/api/inngest/route.ts'],
  "Signed OAuth state binds callback to the authorized organizer flow.": [ 'src/app/api/integrations/google-ads/callback/route.ts', 'src/app/api/integrations/linkedin/callback/route.ts', 'src/app/api/integrations/meta/callback/route.ts', ],
  "Authenticated admin integration management.": [    'src/app/api/integrations/google-ads/connect/route.ts', 'src/app/api/integrations/google-ads/disconnect/route.ts', 'src/app/api/integrations/linkedin/connect/route.ts',
    'src/app/api/integrations/linkedin/disconnect/route.ts', 'src/app/api/integrations/meta/connect/route.ts', 'src/app/api/integrations/meta/disconnect/route.ts',
  ],
  "Invoice capability authorizes this document.": ['src/app/api/invoices/[token]/pdf/route.ts'],
  "Cron secret authorizes the non-production mail capture sink; no event records.": ['src/app/api/mail-capture/route.ts'],
  "MCP authenticates API key or identity and enforces operation permissions.": ['src/app/api/mcp/route.ts'],
  "Cron secret or admin authorization.": [ 'src/app/api/meetup/member-sync/route.ts', 'src/app/api/meetup/recordings-sync/route.ts', 'src/app/api/meetup/sync/route.ts', ],
  "Authenticated consent flow; no anonymous event content.": ['src/app/api/oauth/authorize/route.ts'],
  "OAuth client registration; no event content.": ['src/app/api/oauth/register/route.ts'],
  "OAuth credential exchange; no event content.": ['src/app/api/oauth/token/route.ts'],
  "Authenticated user profile only.": ['src/app/api/profile/meetup/route.ts', 'src/app/api/profile/route.ts'],
  "Write-only bug report intake; no event content is returned.": ['src/app/api/public/bug-reports/route.ts'],
  "Write-only featured-event support intake; no event content is returned.": ['src/app/api/public/contact/route.ts'],
  "Embed capability returns framing policy only, not event content.": ['src/app/api/public/embed-access/route.ts'],
  "Site-wide listing takes no event identifier; publication/visibility filtering belongs to #560.": ['src/app/api/public/next-event/route.ts'],
  "Write-only missing-page telemetry; no event content is returned.": ['src/app/api/public/not-found/route.ts'],
  "Write-only problem intake; no event content is returned.": ['src/app/api/public/report-problem/route.ts'],
  "Signed-in identity or preference capability authorizes subscription management.": ['src/app/api/push/subscribe/route.ts'],
  "Public push configuration; no event records.": ['src/app/api/push/vapid-key/route.ts'],
  "Service status only; no event records.": ['src/app/api/status/route.ts'],
  "Write-only newsletter opt-in; no event content is returned.": ['src/app/api/subscribe/route.ts'],
  "CSAT capability authorizes feedback submission.": ['src/app/api/support/csat/[token]/route.ts'],
  "Write-only analytics ingestion; empty 204 response.": ['src/app/api/track/route.ts'],
  "Upload router delegates authenticated upload policy; no event content response.": ['src/app/api/uploadthing/route.ts'],
  "Scoped API key authorization; no anonymous content.": [    'src/app/api/v1/events/[slug]/checkin/route.ts', 'src/app/api/v1/events/[slug]/faq/route.ts', 'src/app/api/v1/events/[slug]/registrations/route.ts',
    'src/app/api/v1/events/[slug]/rooms/route.ts', 'src/app/api/v1/events/[slug]/route.ts', 'src/app/api/v1/events/[slug]/scholarships/route.ts',
    'src/app/api/v1/events/[slug]/stats/route.ts', 'src/app/api/v1/events/route.ts', ],
}).flatMap(([reason, paths]) => paths.map((path) => [path, reason])));
export function isListedEventApiException(
  path: string,
  exceptions: Record<string, string> = EVENT_API_ACCESS_EXCEPTIONS,
): boolean {
  if (Object.hasOwn(exceptions, path)) return true;
  return false;
}
export function eventApiAccessViolations(sources: Record<string, string>, exceptions = EVENT_API_ACCESS_EXCEPTIONS, middleware = EVENT_API_MIDDLEWARE_ROUTES): string[] {
  return Object.keys(sources).filter((path) => { if (sourceHasMarker(sources[path], { text: 'requirePublicEventAccess', call: true }) ||
    isListedEventApiException(path, exceptions) || Object.hasOwn(middleware, path)) return false; return true; });
}
export function eventCapabilityAccessViolations(sources: Record<string, string>): string[] {
  return EVENT_CAPABILITY_ROUTES.filter(([, file, check]) => { if (sourceHasMarker(sources[file] ?? '', { text: check, call: true })) return false; return true; }).map(([, file]) => file);
}
