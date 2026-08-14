/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  buildSessionRoster,
  sessionRosterToCsv,
} from '@/lib/session-attendance-roster';

/**
 * Session attendance roster CSV for reconciliation (#520).
 * GET /organizer/events/[slug]/attendance/export?sessionId=...
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  await requireAdmin();

  const sessionId = request.nextUrl.searchParams.get('sessionId')?.trim();
  if (!sessionId) {
    return NextResponse.json(
      { error: 'sessionId query parameter is required' },
      { status: 400 }
    );
  }

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
  if (!event) {
    return NextResponse.json({ error: 'Event not found' }, { status: 404 });
  }

  const roster = await buildSessionRoster({
    eventId: event.id,
    sessionId,
  });
  if (!roster) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  const csv = sessionRosterToCsv(roster);
  const safeTitle = roster.session.title
    .replace(/[^a-z0-9-_]+/gi, '_')
    .slice(0, 40);
  const filename = `attendance-${event.slug}-${safeTitle}.csv`;

  return new NextResponse(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}
