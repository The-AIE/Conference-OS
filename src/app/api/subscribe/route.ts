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

/** Marketing-site origins allowed to POST here (static conferenceos.io lead magnets). */
const CORS_ORIGINS = new Set([
  'https://conferenceos.io',
  'https://www.conferenceos.io',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);

function corsHeaders(request: NextRequest): HeadersInit {
  const origin = request.headers.get('origin') ?? '';
  if (!CORS_ORIGINS.has(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function json(
  request: NextRequest,
  body: unknown,
  init?: { status?: number }
): NextResponse {
  return NextResponse.json(body, {
    status: init?.status,
    headers: corsHeaders(request),
  });
}

export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, {
    status: 204,
    headers: corsHeaders(request),
  });
}

export async function POST(request: NextRequest) {
  try {
    const ip = clientIpFromRequest(request);
    const rl = await checkRateLimitPreset('public:subscribe', ip, 'publicSensitive');
    if (!rl.allowed) {
      const res = rateLimitResponse(rl);
      const headers = corsHeaders(request);
      for (const [k, v] of Object.entries(headers)) {
        res.headers.set(k, v);
      }
      return res;
    }

    const body = await request.json();
    const { email, website, eventSlug: rawEventSlug, source: rawSource } = body;

    // Honeypot — a hidden field bots fill in but humans never see.
    if (typeof website === 'string' && website.length > 0) {
      // Pretend success so bots don't learn the honeypot rejected them.
      return json(request, { success: true });
    }

    if (!email || typeof email !== 'string') {
      return json(request, { error: 'Valid email address is required' }, { status: 400 });
    }

    if (!EMAIL_RE.test(email)) {
      return json(request, { error: 'Invalid email format' }, { status: 400 });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const eventSlug =
      typeof rawEventSlug === 'string' && rawEventSlug.trim()
        ? rawEventSlug.trim()
        : null;

    // Optional attribution for static marketing pages (e.g. conferenceos.io
    // organizer skills lead magnet). Allowlist only — never free-form PII.
    const ALLOWED_SOURCES = new Set(['homepage', 'organizer-skills-lead']);
    const requestedSource =
      typeof rawSource === 'string' && ALLOWED_SOURCES.has(rawSource.trim())
        ? rawSource.trim()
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
        return json(request, { error: 'Event not found' }, { status: 404 });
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
      : (requestedSource ?? 'homepage');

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
        tags: eventEsp
          ? [`event:${eventEsp.slug}`, 'stay-in-the-loop']
          : source === 'organizer-skills-lead'
            ? ['stay-in-the-loop', 'organizer-skills-lead']
            : ['stay-in-the-loop'],
      });
      beehiiv = pushed.ok ? 'synced' : pushed.skipped ? 'skipped' : 'failed';
      // Graceful degrade: local upsert already succeeded. Surface a soft
      // warning only when Beehiiv was configured and the remote call failed.
      if (!pushed.ok && !pushed.skipped) {
        return json(request, {
          success: true,
          beehiiv,
          warning:
            'You are on the list. Newsletter sync is temporarily unavailable.',
        });
      }
    }

    return json(request, { success: true, beehiiv });
  } catch {
    return json(request, { error: 'Something went wrong' }, { status: 500 });
  }
}
