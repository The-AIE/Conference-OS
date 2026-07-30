/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { findPublicSpeakerSessionUncached } from '@/lib/public-speaker-session';
import { isPublicShareIdentifier } from '@/lib/speaker-share';

/**
 * GET /api/public/session-card-data?eventSlug=<slug>&sessionId=<id>
 *
 * Lightweight public endpoint used by the edge OG image route
 * (/api/og/speaker-card) which cannot import Prisma directly.
 *
 * Returns minimal speaker + session data — no PII beyond what's
 * already shown on the public schedule page.
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const sessionId = searchParams.get('sessionId');
  const eventSlug = searchParams.get('eventSlug');

  if (!isPublicShareIdentifier(eventSlug) || !isPublicShareIdentifier(sessionId)) {
    return NextResponse.json(
      { error: 'valid eventSlug and sessionId are required' },
      { status: 400 },
    );
  }

  // Password-gated private events must not leak session card data without unlock.
  const { requirePublicEventAccess } = await import('@/lib/public-event-access');
  const access = await requirePublicEventAccess(req, eventSlug);
  if (!access.ok) return access.response;

  const session = await findPublicSpeakerSessionUncached(eventSlug, sessionId);

  if (!session) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  return NextResponse.json(
    {
      title: session.title,
      sessionType: session.sessionType,
      speakerName: session.speakerName,
      speakerTitle: session.speakerTitle,
      speakerCompany: session.speakerCompany,
      // Public schedule already surfaces this; the OG speaker-card route uses
      // it for same-origin portrait compositing (#725) and ignores untrusted hosts.
      speakerPhoto: session.speakerPhoto,
      startTime: session.startTime?.toISOString() ?? null,
      eventName: session.event.name,
      eventSlug: session.event.slug,
      eventTimezone: session.event.timezone,
    },
    {
      headers: {
        'Cache-Control': 'no-store',
      },
    },
  );
}
