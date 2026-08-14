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
  buildMetaAuthorizeUrl,
  getMetaAppConfig,
  signMetaOAuthState,
} from '@/lib/promotions/channels';
import { isNextControlFlowError, parseQuery } from '@/lib/api-validation';
import { errorResponseFromUnknown } from '@/lib/errors';

export const dynamic = 'force-dynamic';

const connectQuerySchema = z.object({
  eventSlug: z.string().optional(),
});

/**
 * GET /api/integrations/meta/connect?eventSlug=...
 * Starts Meta Marketing OAuth (env-gated). Admin only.
 */
export async function GET(request: NextRequest) {
  try {
    const userId = await requireAdmin();

    const query = parseQuery(connectQuerySchema, request);
    if (query instanceof Response) return query;

    const config = getMetaAppConfig();
    if (!config.configured || !config.appId || !config.hasAppSecret) {
      const slug = query.eventSlug;
      const dest = slug
        ? `/organizer/events/${encodeURIComponent(slug)}/promotions?meta=not_configured`
        : '/organizer?meta=not_configured';
      return NextResponse.redirect(new URL(dest, request.url));
    }

    const eventSlug = query.eventSlug?.trim() || undefined;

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
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
