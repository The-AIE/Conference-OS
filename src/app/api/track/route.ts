/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { MARKETING_CONSENT_RESET_KEY, parseMarketingConsent } from "@/lib/marketing-consent-contract";
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { normalizeReferralCode, REFERRAL_COOKIE, REFERRAL_COOKIE_MAX_AGE } from '@/lib/referral-core';
import { isNextControlFlowError, parseBody } from '@/lib/api-validation';
import { prisma } from '@/lib/db';
import {
  expireTrackingCookies,
  ATTRIBUTION_COOKIE_MAX_AGE,
  ATTRIBUTION_FIRST_COOKIE,
  ATTRIBUTION_LAST_COOKIE,
  ATTRIBUTION_VISITOR_COOKIE,
  CLICK_ID_KEYS,
  decodeUtmTouch,
  encodeUtmTouch,
  hasClickIds,
  hasUtmTouch,
  normalizeClickIds,
  normalizeUtmTouch,
  pageViewClickIdData,
  pageViewUtmData,
  type ClickIdTouchInput,
} from '@/lib/marketing-attribution';
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from '@/lib/rate-limit';

const BOT_RE =
  /bot|crawler|spider|crawling|facebookexternalhit|preview|headless|lighthouse|pingdom|uptime/i;

const trackBodySchema = z
  .object({
    path: z.unknown().optional(),
    eventSlug: z.unknown().optional(),
    referrer: z.unknown().optional(),
    utm: z.any().optional(),
    clickIds: z.any().optional(),
  })
  .passthrough();

function clickIdsFromTrackBody(body: {
  clickIds?: unknown;
  [key: string]: unknown;
}) {
  const fromBag =
    body.clickIds && typeof body.clickIds === 'object' && !Array.isArray(body.clickIds)
      ? (body.clickIds as ClickIdTouchInput)
      : {};
  const fromKeys: ClickIdTouchInput = {};
  for (const key of CLICK_ID_KEYS) {
    if (typeof body[key] === 'string') fromKeys[key] = body[key];
  }
  return normalizeClickIds({ ...fromBag, ...fromKeys });
}

export async function POST(request: NextRequest) {
  try {
    // No cookieless records: deny before reading the body or touching storage.
    const consent = parseMarketingConsent(request.headers.get("cookie"));
    if (consent !== "granted") {
      const response = new NextResponse(null, { status: 204 });
      // Keep the route safe when called directly, independently of middleware.
      if (consent === "denied") expireTrackingCookies(request, response);
      return response;
    }
    const ip = clientIpFromRequest(request);
    const rl = await checkRateLimitPreset('public:track', ip, 'publicTrack');
    if (!rl.allowed) {
      return rateLimitResponse(rl);
    }

    const body = await parseBody(trackBodySchema, request);
    if (body instanceof Response) {
      return new Response(null, { status: 204 });
    }
    if (!body.path || typeof body.path !== 'string') {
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

    // Pseudonymous visitor id, available only after consent
    const reset = request.cookies.has(MARKETING_CONSENT_RESET_KEY);
    const existing = reset ? undefined : request.cookies.get(ATTRIBUTION_VISITOR_COOKIE)?.value;
    const visitorId = existing || crypto.randomUUID();
    const bodyTouch = normalizeUtmTouch(body.utm);
    const hasCurrentTouch = hasUtmTouch(bodyTouch);
    const currentTouch = hasCurrentTouch
      ? bodyTouch
      : (!reset && decodeUtmTouch(request.cookies.get(ATTRIBUTION_LAST_COOKIE)?.value)) ||
        {};

    const bodyClickIds = clickIdsFromTrackBody(
      body as { clickIds?: unknown; [key: string]: unknown },
    );
    const clickIdData = hasClickIds(bodyClickIds)
      ? pageViewClickIdData(bodyClickIds)
      : {};

    await prisma.pageView.create({
      data: {
        eventId,
        path: String(body.path).slice(0, 300),
        referrer,
        referrerHost,
        visitorId,
        ...pageViewUtmData(currentTouch),
        ...clickIdData,
        userAgent: userAgent.slice(0, 300) || null,
      },
    });

    const res = new NextResponse(null, { status: 204 });
    const cookieOptions = {
      httpOnly: true,
      maxAge: ATTRIBUTION_COOKIE_MAX_AGE,
      path: '/',
      sameSite: 'lax' as const,
      secure: request.nextUrl.protocol === 'https:',
    };
    if (reset) {
      expireTrackingCookies(request, res);
      res.cookies.set(MARKETING_CONSENT_RESET_KEY, "", { secure: true, path: "/", maxAge: 0 });
    }
    const refCode = normalizeReferralCode(typeof body.ref === "string" ? body.ref : null);
    if (refCode) res.cookies.set(REFERRAL_COOKIE, refCode, { ...cookieOptions, maxAge: REFERRAL_COOKIE_MAX_AGE });
    if (!existing) {
      res.cookies.set(ATTRIBUTION_VISITOR_COOKIE, visitorId, {
        ...cookieOptions,
        maxAge: 365 * 24 * 60 * 60,
      });
    }
    // A normal page-view POST may reuse the stored last touch for reporting,
    // but only an actual UTM-bearing request starts a fresh 90-day window.
    if (hasCurrentTouch) {
      const firstTouch =
        (!reset && decodeUtmTouch(request.cookies.get(ATTRIBUTION_FIRST_COOKIE)?.value)) ||
        bodyTouch;
      res.cookies.set(
        ATTRIBUTION_FIRST_COOKIE,
        encodeUtmTouch(firstTouch),
        cookieOptions,
      );
      res.cookies.set(
        ATTRIBUTION_LAST_COOKIE,
        encodeUtmTouch(bodyTouch),
        cookieOptions,
      );
    }
    return res;
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return new Response(null, { status: 204 });
  }
}
