/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { NextRequest } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';
import { requirePublicEventAccess } from '@/lib/public-event-access';
import {
  loadSpeakerSlidesFile,
  speakerSlidesDownloadAllowed,
} from '@/lib/speaker-slides-access';
import { readSpeakerSlidesBytes, sniffSpeakerSlides } from '@/lib/speaker-slides-upload';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ sessionId: string }> },
) {
  try {
    const { sessionId } = await context.params;
    if (!sessionId?.trim()) return errorResponse('ERR_API_002');
    const file = await loadSpeakerSlidesFile(sessionId);
    if (!file) return errorResponse('ERR_API_002');
    const user = await getCurrentUser();
    const actor = user
      ? { id: user.id, email: user.email, verifiedEmails: user.verifiedEmails }
      : null;
    const privileged = await speakerSlidesDownloadAllowed({
      actor,
      sessionId: file.sessionId,
      eventId: file.eventId,
      submissionId: file.submissionId,
      published: false,
    });
    if (!privileged) {
      if (!file.published) return errorResponse('ERR_API_002');
      const access = await requirePublicEventAccess(request, file.eventSlug);
      if (!access.ok) return access.response;
    }

    const upstream = await fetch(file.providerUrl);
    if (!upstream.ok) return errorResponse('ERR_API_002');
    const bytes = await readSpeakerSlidesBytes(upstream);
    if (!bytes) return errorResponse('ERR_API_002');
    const sniffed = sniffSpeakerSlides(bytes);
    if (!sniffed.ok) return errorResponse('ERR_API_002');
    return new Response(Buffer.from(bytes), {
      headers: {
        'Content-Type': sniffed.contentType,
        'Content-Disposition': `attachment; filename="slides.${sniffed.kind}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    return errorResponseFromUnknown(error);
  }
}
