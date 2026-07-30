/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth';
import { disconnectGoogleAdsConnection } from '@/lib/promotions/channels';

export const dynamic = 'force-dynamic';

/**
 * POST /api/integrations/google-ads/disconnect
 * Clears stored OAuth tokens. Admin only.
 */
export async function POST(request: NextRequest) {
  try {
    await requireAdmin();
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  await disconnectGoogleAdsConnection();

  const eventSlug = request.nextUrl.searchParams.get('eventSlug');
  if (eventSlug) {
    return NextResponse.redirect(
      new URL(
        `/organizer/events/${encodeURIComponent(eventSlug)}/promotions?google_ads=disconnected`,
        request.url
      )
    );
  }

  return NextResponse.json({ success: true });
}

/** GET mutations are CSRF-prone — use POST only. */
export async function GET() {
  return NextResponse.json(
    { error: 'Method not allowed. Use POST to disconnect.' },
    { status: 405, headers: { Allow: 'POST' } }
  );
}
