/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest, NextResponse } from 'next/server';
import { recordNotFoundHit } from '@/lib/not-found-reporting';
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from '@/lib/rate-limit';

const BOT_RE =
  /bot|crawler|spider|crawling|facebookexternalhit|preview|headless|lighthouse|pingdom|uptime/i;

/**
 * POST /api/public/not-found
 * Browser beacon from smart 404 pages. Sampled DomainEvent persistence (#15).
 */
export async function POST(request: NextRequest) {
  try {
    const ip = clientIpFromRequest(request);
    const rl = await checkRateLimitPreset('public:not-found', ip, 'publicTrack');
    if (!rl.allowed) {
      return rateLimitResponse(rl);
    }

    const userAgent = request.headers.get('user-agent') || '';
    if (BOT_RE.test(userAgent)) {
      return new Response(null, { status: 204 });
    }

    const body = await request.json().catch(() => null);
    if (!body?.path || typeof body.path !== 'string') {
      return new Response(null, { status: 204 });
    }

    const selfHost = request.headers.get('host');
    await recordNotFoundHit(
      {
        path: body.path,
        referrer:
          typeof body.referrer === 'string' ? body.referrer : null,
        userAgent,
        eventSlug:
          typeof body.eventSlug === 'string' ? body.eventSlug : null,
      },
      { selfHost }
    );

    return new NextResponse(null, { status: 204 });
  } catch {
    // Never fail the 404 page because reporting broke.
    return new NextResponse(null, { status: 204 });
  }
}
