/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextResponse } from 'next/server';
import { isNextControlFlowError } from '@/lib/api-validation';
import { prisma } from '@/lib/db';
import { errorResponseFromUnknown } from '@/lib/errors';

export const dynamic = 'force-dynamic';

// Backs the site-wide sticky countdown bar (StickyCountdownBar). Same
// "next published event, soonest first" query as the homepage's nextEvent
// lookup — kept as a tiny API route (rather than a server prop) because
// the bar itself lives in the root layout, which needs to stay a client
// component to read the current pathname and hide itself on
// /organizer, /sign-in, etc.
export async function GET() {
  try {
    const event = await prisma.event.findFirst({
      where: {
        status: 'PUBLISHED',
        startDate: { gte: new Date() },
        // #116: private events are unlisted (countdown bar is public marketing).
        OR: [{ visibility: null }, { visibility: 'PUBLIC' }],
      },
      orderBy: { startDate: 'asc' },
      select: { name: true, slug: true, startDate: true },
    });
    if (!event) {
      return NextResponse.json(null, {
        headers: { 'Cache-Control': 'public, max-age=300' },
      });
    }
    return NextResponse.json(event, {
      headers: { 'Cache-Control': 'public, max-age=300' },
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
