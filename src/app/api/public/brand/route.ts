/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { isNextControlFlowError, parseQuery } from '@/lib/api-validation';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';
import { getPublicBrand } from '@/lib/public-brand';
import { requirePublicEventAccess } from '@/lib/public-event-access';

const brandQuerySchema = z.object({
  slug: z.string().optional(),
});

export async function GET(request: NextRequest) {
  try {
    const parsed = parseQuery(brandQuerySchema, request);
    if (parsed instanceof Response) return parsed;
    const slug = parsed.slug?.trim();

    // With no slug, use the Organization singleton brand so non-event pages reflect the logo configured
    // at /organizer/organization.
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

    const access = await requirePublicEventAccess(request, slug);
    if (!access.ok) return errorResponse(access.response.status === 404 ? 'ERR_API_002' : 'ERR_AUTH_001');

    const brand = await getPublicBrand(slug);
    if (!brand) {
      return errorResponse('ERR_API_002', { message: 'Not found' });
    }

    const { eventSlug: _eventSlug, ...body } = brand;
    void _eventSlug;

    return NextResponse.json(body, {
      // Visibility and password changes must take effect on the next request.
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
