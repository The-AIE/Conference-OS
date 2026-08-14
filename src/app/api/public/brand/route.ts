/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { isNextControlFlowError, parseQuery } from '@/lib/api-validation';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';
import { getPublicBrand } from '@/lib/public-brand';

const brandQuerySchema = z.object({
  slug: z.string().optional(),
});

export async function GET(request: NextRequest) {
  try {
    const parsed = parseQuery(brandQuerySchema, request);
    if (parsed instanceof Response) return parsed;
    const slug = parsed.slug;

    // No slug → site-level brand from the Organization singleton (#834). The
    // public header used to fall back to a generic rocket + the literal
    // "Conference" on every non-event page, ignoring the logo an organizer
    // had already set at /organizer/organization.
    if (!slug) {
      const brand = await getPublicBrand('');
      // Strip the layout-only eventSlug key from the JSON body so external
      // consumers keep the same shape as before the SSR seed.
      const { eventSlug: _eventSlug, ...body } = brand!;
      void _eventSlug;
      return NextResponse.json(body, {
        // Safe to cache longer than the event-slug branch below only because
        // every field here is either hardcoded (registerCta/showRegisterCta/
        // cfpOpen are always null/false/false on this branch) or slow-changing
        // org branding — there is no organizer-decision field whose staleness
        // would matter. If this branch ever starts returning a real live
        // decision field, shorten its cache to match the event-slug branch's
        // reasoning, not this one's.
        headers: { 'Cache-Control': 'public, max-age=60' },
      });
    }

    const brand = await getPublicBrand(slug);
    if (!brand) {
      return errorResponse('ERR_API_002', { message: 'Not found' });
    }

    const { eventSlug: _eventSlug, ...body } = brand;
    void _eventSlug;

    return NextResponse.json(body, {
      // A 60s cache here (matching the site-level branch above) let an
      // organizer flip externalTicketUrl/ticketSaleOpen/cfpOpen and have the
      // nav-fetched header keep showing the pre-change CTA for up to a full
      // minute after a page revalidation already reflected the new value
      // server-side elsewhere (hero, register page) — a real, observed
      // staleness gap (#784 follow-up). This payload carries organizer
      // decisions that must read as live, not branding that rarely changes.
      // Deliberately no `stale-while-revalidate`: that directive lets a
      // client keep serving an already-stale response while refetching in
      // the background, which would push the real worst case past
      // max-age — for organizer-decision state, the worst case must be
      // bounded exactly at max-age.
      headers: { 'Cache-Control': 'public, max-age=5' },
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
