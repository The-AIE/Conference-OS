/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth';
import {
  buildMetaAuthorizeUrl,
  getMetaAppConfig,
  signMetaOAuthState,
} from '@/lib/promotions/channels';

export const dynamic = 'force-dynamic';

/**
 * GET /api/integrations/meta/connect?eventSlug=...
 * Starts Meta Marketing OAuth (env-gated). Admin only.
 */
export async function GET(request: NextRequest) {
  let userId: string;
  try {
    userId = await requireAdmin();
  } catch {
    return NextResponse.redirect(new URL('/sign-in', request.url));
  }

  const config = getMetaAppConfig();
  if (!config.configured || !config.appId || !config.hasAppSecret) {
    const slug = request.nextUrl.searchParams.get('eventSlug');
    const dest = slug
      ? `/organizer/events/${encodeURIComponent(slug)}/promotions?meta=not_configured`
      : '/organizer?meta=not_configured';
    return NextResponse.redirect(new URL(dest, request.url));
  }

  const eventSlug =
    request.nextUrl.searchParams.get('eventSlug')?.trim() || undefined;

  const state = signMetaOAuthState({
    eventSlug,
    clerkUserId: userId,
  });

  const authorizeUrl = buildMetaAuthorizeUrl({ state });
  if (!authorizeUrl) {
    const dest = eventSlug
      ? `/organizer/events/${encodeURIComponent(eventSlug)}/promotions?meta=error`
      : '/organizer?meta=error';
    return NextResponse.redirect(new URL(dest, request.url));
  }

  return NextResponse.redirect(authorizeUrl);
}
