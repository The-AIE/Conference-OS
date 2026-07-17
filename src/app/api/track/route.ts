/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';

const BOT_RE =
  /bot|crawler|spider|crawling|facebookexternalhit|preview|headless|lighthouse|pingdom|uptime/i;

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    if (!body?.path || typeof body.path !== 'string') {
      return new Response(null, { status: 204 });
    }

    const userAgent = request.headers.get('user-agent') || '';
    if (BOT_RE.test(userAgent)) {
      return new Response(null, { status: 204 });
    }

    // Resolve event from slug when provided
    let eventId: string | null = null;
    if (body.eventSlug && typeof body.eventSlug === 'string') {
      const event = await prisma.event.findUnique({
        where: { slug: body.eventSlug },
        select: { id: true },
      });
      eventId = event?.id ?? null;
    }

    // Only keep external referrers
    let referrer: string | null = null;
    let referrerHost: string | null = null;
    if (body.referrer && typeof body.referrer === 'string') {
      try {
        const url = new URL(body.referrer);
        const selfHost = request.headers.get('host');
        if (url.host && url.host !== selfHost) {
          referrer = body.referrer.slice(0, 500);
          referrerHost = url.host;
        }
      } catch {
        // ignore malformed referrers
      }
    }

    // Anonymous visitor id via cookie
    const existing = request.cookies.get('cos_vid')?.value;
    const visitorId = existing || crypto.randomUUID();

    await prisma.pageView.create({
      data: {
        eventId,
        path: String(body.path).slice(0, 300),
        referrer,
        referrerHost,
        visitorId,
        userAgent: userAgent.slice(0, 300) || null,
      },
    });

    const res = new Response(null, { status: 204 });
    if (!existing) {
      res.headers.set(
        'Set-Cookie',
        `cos_vid=${visitorId}; Path=/; Max-Age=31536000; SameSite=Lax`
      );
    }
    return res;
  } catch {
    return new Response(null, { status: 204 });
  }
}
