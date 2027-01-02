/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { getCurrentUser } from '@/lib/auth';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';
import {
  loadSpeakerSlidesFile,
  speakerSlidesDownloadAllowed,
} from '@/lib/speaker-slides-access';
import { sniffSpeakerSlides } from '@/lib/speaker-slides-upload';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  context: { params: Promise<{ sessionId: string }> },
) {
  try {
    const { sessionId } = await context.params;
    if (!sessionId?.trim()) return errorResponse('ERR_API_002');
    const file = await loadSpeakerSlidesFile(sessionId);
    if (!file) return errorResponse('ERR_API_002');
    const user = await getCurrentUser();
    const allowed = await speakerSlidesDownloadAllowed({
      actor: user ? { id: user.id, email: user.email, verifiedEmails: user.verifiedEmails } : null,
      sessionId: file.sessionId,
      eventId: file.eventId,
      submissionId: file.submissionId,
      published: file.published,
    });
    if (!allowed) return errorResponse('ERR_API_002');

    const upstream = await fetch(file.providerUrl);
    if (!upstream.ok) return errorResponse('ERR_API_002');
    const bytes = new Uint8Array(await upstream.arrayBuffer());
    const sniffed = sniffSpeakerSlides(bytes);
    if (!sniffed.ok) return errorResponse('ERR_API_002');
    return new Response(bytes, {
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
