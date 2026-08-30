/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextResponse } from 'next/server';
import { recordActivity } from '@/lib/activity-write-server';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';
import { isNextControlFlowError } from '@/lib/api-validation';
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from '@/lib/rate-limit';
import {
  assembleEventPressKit,
  resolveMediaResourcesAccess,
} from '@/lib/media-resources-server';
import {
  mediaAssetDownloadActivity,
  parseMediaAssetKind,
  resolvePressKitDownloadTarget,
} from '@/lib/media-resources';

export const dynamic = 'force-dynamic';

/**
 * Asset download for the tokenized press kit (#793).
 *
 * Granularity: one activity row per click of a Download control — event
 * logo/banner, a speaker headshot, or an organizer-uploaded file. Viewing
 * the page (including inline <img> of those assets) does not record a
 * download. Redirects to the already-curated asset URL after writing
 * activity attributed to the outlet.
 */
export async function GET(
  request: Request,
  context: {
    params: Promise<{ eventSlug: string; accessToken: string }>;
  }
) {
  try {
    const ip = clientIpFromRequest(request);
    const rl = await checkRateLimitPreset(
      'public:media-resources-download',
      ip,
      'publicBurst'
    );
    if (!rl.allowed) {
      return rateLimitResponse(rl);
    }

    const { eventSlug, accessToken } = await context.params;
    const url = new URL(request.url);
    const kind = parseMediaAssetKind(url.searchParams.get('kind'));
    const id = (url.searchParams.get('id') ?? '').trim();
    if (!kind || !id) {
      return errorResponse('ERR_API_002', { message: 'Not found' });
    }

    const access = await resolveMediaResourcesAccess({ eventSlug, accessToken });
    if (!access.ok) {
      return errorResponse('ERR_API_002', { message: 'Not found' });
    }

    const kit = await assembleEventPressKit(access.registration.eventId);
    if (!kit) {
      return errorResponse('ERR_API_002', { message: 'Not found' });
    }

    const target = resolvePressKitDownloadTarget(kit, kind, id);
    if (!target) {
      return errorResponse('ERR_API_002', { message: 'Not found' });
    }

    await recordActivity(
      mediaAssetDownloadActivity({
        eventId: access.registration.eventId,
        registration: access.registration,
        target,
      })
    );

    let destination: URL;
    try {
      destination = new URL(target.url, request.url);
    } catch {
      return errorResponse('ERR_API_002', { message: 'Not found' });
    }
    if (
      destination.protocol !== 'https:' &&
      destination.protocol !== 'http:'
    ) {
      return errorResponse('ERR_API_002', { message: 'Not found' });
    }

    const response = NextResponse.redirect(destination, 302);
    response.headers.set('Cache-Control', 'private, no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return response;
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
