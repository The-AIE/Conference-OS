/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from '@/lib/db';
import {
  newsletterSourceForEvent,
  pushEmailToBeehiiv,
  resolveBeehiivSubscribeTarget,
} from '@/lib/esp/newsletter-subscribe';
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from '@/lib/rate-limit';
import { NextRequest, NextResponse } from 'next/server';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request: NextRequest) {
  try {
    const ip = clientIpFromRequest(request);
    const rl = await checkRateLimitPreset('public:subscribe', ip, 'publicSensitive');
    if (!rl.allowed) {
      return rateLimitResponse(rl);
    }

    const body = await request.json();
    const { email, website, eventSlug: rawEventSlug } = body;

    // Honeypot — a hidden field bots fill in but humans never see.
    if (typeof website === 'string' && website.length > 0) {
      // Pretend success so bots don't learn the honeypot rejected them.
      return NextResponse.json({ success: true });
    }

    if (!email || typeof email !== 'string') {
      return NextResponse.json({ error: 'Valid email address is required' }, { status: 400 });
    }

    if (!EMAIL_RE.test(email)) {
      return NextResponse.json({ error: 'Invalid email format' }, { status: 400 });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const eventSlug =
      typeof rawEventSlug === 'string' && rawEventSlug.trim()
        ? rawEventSlug.trim()
        : null;

    let eventEsp: {
      slug: string;
      espEnabled: boolean;
      espProvider: string | null;
      espListId: string | null;
    } | null = null;

    if (eventSlug) {
      const event = await prisma.event.findUnique({
        where: { slug: eventSlug },
        select: {
          slug: true,
          espEnabled: true,
          espProvider: true,
          espListId: true,
        },
      });
      if (!event) {
        return NextResponse.json({ error: 'Event not found' }, { status: 404 });
      }
      eventEsp = {
        slug: event.slug,
        espEnabled: event.espEnabled,
        espProvider: event.espProvider,
        espListId: event.espListId,
      };
    }

    const source = eventEsp
      ? newsletterSourceForEvent(eventEsp.slug)
      : 'homepage';

    // Local durable record first — source of truth when Beehiiv is absent.
    await prisma.newsletterSubscriber.upsert({
      where: { email: normalizedEmail },
      update: { source },
      create: { email: normalizedEmail, source },
    });

    const target = resolveBeehiivSubscribeTarget(eventEsp);
    let beehiiv: 'synced' | 'skipped' | 'failed' = 'skipped';

    if (target) {
      const pushed = await pushEmailToBeehiiv({
        email: normalizedEmail,
        eventSlug: eventEsp?.slug ?? null,
        publicationId: target.publicationId,
        tags: eventEsp ? [`event:${eventEsp.slug}`, 'stay-in-the-loop'] : ['stay-in-the-loop'],
      });
      beehiiv = pushed.ok ? 'synced' : pushed.skipped ? 'skipped' : 'failed';
      // Graceful degrade: local upsert already succeeded. Surface a soft
      // warning only when Beehiiv was configured and the remote call failed.
      if (!pushed.ok && !pushed.skipped) {
        return NextResponse.json({
          success: true,
          beehiiv,
          warning:
            'You are on the list. Newsletter sync is temporarily unavailable.',
        });
      }
    }

    return NextResponse.json({ success: true, beehiiv });
  } catch {
    return NextResponse.json({ error: 'Something went wrong' }, { status: 500 });
  }
}
