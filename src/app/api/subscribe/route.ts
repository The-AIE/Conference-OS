/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from 'zod';
import { isNextControlFlowError, parseBody } from '@/lib/api-validation';
import { assertNotBot } from '@/lib/bot-protection';
import { prisma } from '@/lib/db';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';
import {
  newsletterSourceForEvent,
  pushEmailToBeehiiv,
  resolveBeehiivSubscribeTarget,
  resolveSignupFlowRedirectUrl,
} from '@/lib/esp/newsletter-subscribe';
import { reconstructSignupRoutingConfig } from '@/lib/esp/signup-routing';
import { resolveEspBinding } from '@/lib/site-integration-settings';
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from '@/lib/rate-limit';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

const subscribeBodySchema = z
  .object({
    email: z.unknown().optional(),
    website: z.unknown().optional(),
    eventSlug: z.unknown().optional(),
    source: z.unknown().optional(),
  })
  .passthrough();

/**
 * Apply BotID only to same-origin traffic, because external marketing pages
 * cannot carry this app's challenge signal. Cross-origin callers still use
 * the rate limit and honeypot below.
 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Marketing-site origins allowed to POST here (static conferenceos.io lead magnets). */
const CORS_ORIGINS = new Set([
  'https://conferenceos.io',
  'https://www.conferenceos.io',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);

/**
 * The subset of `CORS_ORIGINS` that is a real, separate, external
 * deployment BotID structurally cannot classify (see the file-level
 * comment above) — excludes the two localhost entries, which are
 * same-machine dev/test traffic, not a production caller BotID needs to
 * be bypassed for.
 */
const EXTERNAL_MARKETING_ORIGINS = new Set([
  'https://conferenceos.io',
  'https://www.conferenceos.io',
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

function withCors(request: NextRequest, res: Response): NextResponse {
  const next =
    res instanceof NextResponse ? res : new NextResponse(res.body, res);
  const headers = corsHeaders(request);
  for (const [k, v] of Object.entries(headers)) {
    next.headers.set(k, v);
  }
  return next;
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
      return withCors(request, rateLimitResponse(rl));
    }

    const body = await parseBody(subscribeBodySchema, request);
    if (body instanceof Response) {
      return withCors(request, body);
    }
    const { email, website, eventSlug: rawEventSlug, source: rawSource } = body;

    // Honeypot — a hidden field bots fill in but humans never see.
    if (typeof website === 'string' && website.length > 0) {
      // Pretend success so bots don't learn the honeypot rejected them.
      return json(request, { success: true });
    }

    // Classify same-origin bots before any database read or write, but only
    // for traffic BotID can actually
    // see. A request whose Origin matches a known external marketing
    // deployment is exempted (see the file-level comment above): it never
    // carries this app's BotID challenge signal regardless of whether
    // it's a real user or a bot, so subjecting it to the check would add a
    // new false-positive block surface, not real protection. That leg
    // keeps exactly the rate-limit + honeypot coverage it already had
    // above, unchanged.
    const origin = request.headers.get('origin') ?? '';
    if (!EXTERNAL_MARKETING_ORIGINS.has(origin)) {
      const bot = await assertNotBot();
      if (!bot.ok) {
        return withCors(
          request,
          errorResponse('ERR_AUTH_002', { message: bot.error }),
        );
      }
    }

    if (!email || typeof email !== 'string') {
      return withCors(
        request,
        errorResponse('ERR_API_001', { message: 'Valid email address is required' }),
      );
    }

    if (!EMAIL_RE.test(email)) {
      return withCors(
        request,
        errorResponse('ERR_API_001', { message: 'Invalid email format' }),
      );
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
      id: string;
      slug: string;
      espEnabled: boolean;
      espProvider: string | null;
      espListId: string | null;
    } | null = null;

    if (eventSlug) {
      const event = await prisma.event.findUnique({
        where: { slug: eventSlug },
        select: {
          id: true,
          slug: true,
          espEnabled: true,
          espProvider: true,
          espListId: true,
        },
      });
      if (!event) {
        return withCors(
          request,
          errorResponse('ERR_API_002', { message: 'Event not found' }),
        );
      }
      // Prefer deployment-wide SiteIntegrationSettings.
      const binding = await resolveEspBinding({
        eventFallback: {
          espEnabled: event.espEnabled,
          espProvider: event.espProvider,
          espListId: event.espListId,
        },
      });
      eventEsp = {
        id: event.id,
        slug: event.slug,
        espEnabled: binding.espEnabled,
        espProvider: binding.espProvider,
        espListId: binding.espListId,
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

    // Onboarding entry-point routing (#79): if this event has a signup
    // flow configured for the newsletter box, redirect the subscriber to
    // that flow's first step instead of the plain confirmation. Best-
    // effort — a lookup failure here must never turn an already-
    // successful subscribe into an error response.
    let redirectUrl: string | null = null;
    if (beehiiv === 'synced' && eventEsp && target) {
      try {
        const integration = await prisma.eventIntegration.findUnique({
          where: {
            eventId_integrationId: {
              eventId: eventEsp.id,
              integrationId: 'beehiiv',
            },
          },
          select: { config: true },
        });
        const signupRouting = reconstructSignupRoutingConfig(
          (integration?.config as Record<string, unknown> | null)
            ?.signupRouting,
        );
        if (signupRouting?.newsletterBoxSignupFlowId) {
          redirectUrl = await resolveSignupFlowRedirectUrl({
            publicationId: target.publicationId,
            signupFlowId: signupRouting.newsletterBoxSignupFlowId,
          });
        }
      } catch {
        // Never let a routing lookup failure affect the subscribe response.
        redirectUrl = null;
      }
    }

    return json(request, {
      success: true,
      beehiiv,
      ...(redirectUrl ? { redirectUrl } : {}),
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return withCors(
      request,
      errorResponseFromUnknown(err, 'ERR_API_004', {
        message: 'Something went wrong',
      }),
    );
  }
}
