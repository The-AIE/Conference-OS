/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth';
import {
  buildLinkedInAuthorizeUrl,
  getLinkedInAppConfig,
  signLinkedInOAuthState,
} from '@/lib/promotions/channels';

export const dynamic = 'force-dynamic';

/**
 * GET /api/integrations/linkedin/connect?eventSlug=...
 * Starts LinkedIn Marketing OAuth (env-gated). Admin only.
 */
export async function GET(request: NextRequest) {
  let userId: string;
  try {
    userId = await requireAdmin();
  } catch {
    return NextResponse.redirect(new URL('/sign-in', request.url));
  }

  const config = getLinkedInAppConfig();
  if (!config.configured || !config.clientId || !config.hasClientSecret) {
    const slug = request.nextUrl.searchParams.get('eventSlug');
    const dest = slug
      ? `/organizer/events/${encodeURIComponent(slug)}/promotions?linkedin=not_configured`
      : '/organizer?linkedin=not_configured';
    return NextResponse.redirect(new URL(dest, request.url));
  }

  const eventSlug =
    request.nextUrl.searchParams.get('eventSlug')?.trim() || undefined;

  const state = signLinkedInOAuthState({
    eventSlug,
    clerkUserId: userId,
  });

  const authorizeUrl = buildLinkedInAuthorizeUrl({ state });
  if (!authorizeUrl) {
    const dest = eventSlug
      ? `/organizer/events/${encodeURIComponent(eventSlug)}/promotions?linkedin=error`
      : '/organizer?linkedin=error';
    return NextResponse.redirect(new URL(dest, request.url));
  }

  return NextResponse.redirect(authorizeUrl);
}
