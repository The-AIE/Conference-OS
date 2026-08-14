/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isNextControlFlowError, parseQuery } from '@/lib/api-validation';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';
import { findPublicSpeakerSessionUncached } from '@/lib/public-speaker-session';
import { isPublicShareIdentifier } from '@/lib/speaker-share';

const sessionCardQuerySchema = z.object({
  eventSlug: z.string(),
  sessionId: z.string(),
});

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
  try {
    const parsed = parseQuery(sessionCardQuerySchema, req, {
      message: 'valid eventSlug and sessionId are required',
    });
    if (parsed instanceof Response) return parsed;
    const { sessionId, eventSlug } = parsed;

    if (!isPublicShareIdentifier(eventSlug) || !isPublicShareIdentifier(sessionId)) {
      return errorResponse('ERR_API_001', {
        message: 'valid eventSlug and sessionId are required',
      });
    }

    // Password-gated private events must not leak session card data without unlock.
    const { requirePublicEventAccess } = await import('@/lib/public-event-access');
    const access = await requirePublicEventAccess(req, eventSlug);
    if (!access.ok) return access.response;

    const session = await findPublicSpeakerSessionUncached(eventSlug, sessionId);

    if (!session) {
      return errorResponse('ERR_API_002', { message: 'Session not found' });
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
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
