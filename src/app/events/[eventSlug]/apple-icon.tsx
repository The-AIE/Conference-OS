/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Render the 180×180 Apple touch icon through the shared square-crop pipeline using Node because
 * Prisma's pg adapter requires it. Keep this file beside icon.tsx outside the public route group so
 * Next serves /events/{slug}/apple-icon without a hashed suffix.
 */
export const runtime = 'nodejs';

import { FAVICON_SIZE_APPLE } from '@/lib/event-favicon';
import { renderEventIconResponse } from '@/lib/event-icon-response';

export const size = {
  width: FAVICON_SIZE_APPLE,
  height: FAVICON_SIZE_APPLE,
};
export const contentType = 'image/png';

export default async function AppleIcon({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  return renderEventIconResponse({ eventSlug, edge: FAVICON_SIZE_APPLE });
}
