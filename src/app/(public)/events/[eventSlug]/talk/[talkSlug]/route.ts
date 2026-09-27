/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { resolveLegacyTalkRedirect } from '@/lib/legacy-talk-redirect';

export const dynamic = 'force-dynamic';

/**
 * Landing point for legacy talk URLs from the retired per-year sites
 * (see src/lib/legacy-year-subdomains.ts). Redirects to the session's
 * public page when the slug resolves, otherwise to the schedule.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventSlug: string; talkSlug: string }> },
) {
  const { eventSlug, talkSlug } = await params;
  const target = await resolveLegacyTalkRedirect(eventSlug, talkSlug);
  const incoming = new URL(request.url);
  // Same-origin path only; carry the legacy query (utm_*, etc.) through
  // without overriding anything the target already sets.
  const location = new URL(target.path, incoming.origin);
  // Snapshot first so repeated incoming keys (?tag=a&tag=b) keep every value.
  const targetKeys = new Set(location.searchParams.keys());
  for (const [key, value] of incoming.searchParams) {
    if (!targetKeys.has(key)) location.searchParams.append(key, value);
  }
  return Response.redirect(location, target.permanent ? 308 : 307);
}
