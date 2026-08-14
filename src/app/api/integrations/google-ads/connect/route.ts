/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdmin } from '@/lib/auth';
import {
  buildGoogleAdsAuthorizeUrl,
  getGoogleAdsAppConfig,
  signGoogleAdsOAuthState,
} from '@/lib/promotions/channels';
import { isNextControlFlowError, parseQuery } from '@/lib/api-validation';
import { errorResponseFromUnknown } from '@/lib/errors';

export const dynamic = 'force-dynamic';

const connectQuerySchema = z.object({
  eventSlug: z.string().optional(),
});

/**
 * GET /api/integrations/google-ads/connect?eventSlug=...
 * Starts Google Ads OAuth (env-gated). Admin only.
 */
export async function GET(request: NextRequest) {
  try {
    const userId = await requireAdmin();

    const query = parseQuery(connectQuerySchema, request);
    if (query instanceof Response) return query;

    const config = getGoogleAdsAppConfig();
    if (
      !config.configured ||
      !config.clientId ||
      !config.hasClientSecret ||
      !config.hasDeveloperToken
    ) {
      const slug = query.eventSlug;
      const dest = slug
        ? `/organizer/events/${encodeURIComponent(slug)}/promotions?google_ads=not_configured`
        : '/organizer?google_ads=not_configured';
      return NextResponse.redirect(new URL(dest, request.url));
    }

    const eventSlug = query.eventSlug?.trim() || undefined;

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
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
