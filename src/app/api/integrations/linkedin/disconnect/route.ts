/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminApi } from '@/lib/auth';
import { disconnectLinkedInConnection } from '@/lib/promotions/channels';
import { isNextControlFlowError, parseQuery } from '@/lib/api-validation';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';

export const dynamic = 'force-dynamic';

const disconnectQuerySchema = z.object({
  eventSlug: z.string().optional(),
});

/**
 * POST /api/integrations/linkedin/disconnect
 * Clears stored OAuth tokens. Admin only.
 */
export async function POST(request: NextRequest) {
  try {
    const authError = await requireAdminApi();
    if (authError) return authError;

    await disconnectLinkedInConnection();

    const query = parseQuery(disconnectQuerySchema, request);
    if (query instanceof Response) return query;

    const eventSlug = query.eventSlug;
    if (eventSlug) {
      return NextResponse.redirect(
        new URL(
          `/organizer/events/${encodeURIComponent(eventSlug)}/promotions?linkedin=disconnected`,
          request.url
        )
      );
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

/** GET mutations are CSRF-prone — use POST only. */
export async function GET() {
  try {
    return errorResponse('ERR_API_005', {
      message: 'Method not allowed. Use POST to disconnect.',
      headers: { Allow: 'POST' },
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
