/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Per-event Apple touch icon (180×180) (#746 / #1752).
 * Same logo → square-crop pipeline as icon.tsx; separate file so Next injects
 * rel="apple-touch-icon" on public event pages.
 *
 * Colocated with icon.tsx outside `(public)` so the served path stays
 * `/events/{slug}/apple-icon` (not `apple-icon-9d2qa4`). See icon.tsx.
 *
 * Node, not Edge: shares `renderEventIconResponse`, which queries Postgres
 * through Prisma's `pg` adapter.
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
