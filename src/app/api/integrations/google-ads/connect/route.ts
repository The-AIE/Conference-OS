/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth';
import {
  buildGoogleAdsAuthorizeUrl,
  getGoogleAdsAppConfig,
  signGoogleAdsOAuthState,
} from '@/lib/promotions/channels';

export const dynamic = 'force-dynamic';

/**
 * GET /api/integrations/google-ads/connect?eventSlug=...
 * Starts Google Ads OAuth (env-gated). Admin only.
 */
export async function GET(request: NextRequest) {
  let userId: string;
  try {
    userId = await requireAdmin();
  } catch {
    return NextResponse.redirect(new URL('/sign-in', request.url));
  }

  const config = getGoogleAdsAppConfig();
  if (
    !config.configured ||
    !config.clientId ||
    !config.hasClientSecret ||
    !config.hasDeveloperToken
  ) {
    const slug = request.nextUrl.searchParams.get('eventSlug');
    const dest = slug
      ? `/organizer/events/${encodeURIComponent(slug)}/promotions?google_ads=not_configured`
      : '/organizer?google_ads=not_configured';
    return NextResponse.redirect(new URL(dest, request.url));
  }

  const eventSlug =
    request.nextUrl.searchParams.get('eventSlug')?.trim() || undefined;

  const state = signGoogleAdsOAuthState({
    eventSlug,
    clerkUserId: userId,
  });

  const authorizeUrl = buildGoogleAdsAuthorizeUrl({ state });
  if (!authorizeUrl) {
    const dest = eventSlug
      ? `/organizer/events/${encodeURIComponent(eventSlug)}/promotions?google_ads=error`
      : '/organizer?google_ads=error';
    return NextResponse.redirect(new URL(dest, request.url));
  }

  return NextResponse.redirect(authorizeUrl);
}
