/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth';
import { disconnectMetaConnection } from '@/lib/promotions/channels';

export const dynamic = 'force-dynamic';

/**
 * POST /api/integrations/meta/disconnect
 * Clears stored OAuth tokens. Admin only.
 */
export async function POST(request: NextRequest) {
  try {
    await requireAdmin();
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  await disconnectMetaConnection();

  const eventSlug = request.nextUrl.searchParams.get('eventSlug');
  if (eventSlug) {
    return NextResponse.redirect(
      new URL(
        `/organizer/events/${encodeURIComponent(eventSlug)}/promotions?meta=disconnected`,
        request.url
      )
    );
  }

  return NextResponse.json({ success: true });
}

export async function GET(request: NextRequest) {
  // Allow GET for simple link-based disconnect from UI.
  try {
    await requireAdmin();
  } catch {
    return NextResponse.redirect(new URL('/sign-in', request.url));
  }

  await disconnectMetaConnection();
  const eventSlug = request.nextUrl.searchParams.get('eventSlug');
  const path = eventSlug
    ? `/organizer/events/${encodeURIComponent(eventSlug)}/promotions?meta=disconnected`
    : '/organizer?meta=disconnected';
  return NextResponse.redirect(new URL(path, request.url));
}
