/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';

/**
 * GET /api/public/session-card-data?sessionId=<id>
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

  if (!sessionId) {
    return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
  }

  const session = await prisma.session.findUnique({
    where: { id: sessionId, isPublished: true },
    select: {
      title: true,
      sessionType: true,
      speakerName: true,
      speakerTitle: true,
      speakerCompany: true,
      speakerPhoto: true,
      startTime: true,
      event: { select: { name: true, slug: true } },
    },
  });

  if (!session) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  return NextResponse.json({
    title: session.title,
    sessionType: session.sessionType,
    speakerName: session.speakerName,
    speakerTitle: session.speakerTitle,
    speakerCompany: session.speakerCompany,
    speakerPhoto: session.speakerPhoto,
    startTime: session.startTime?.toISOString() ?? null,
    eventName: session.event.name,
    eventSlug: session.event.slug,
  });
}
