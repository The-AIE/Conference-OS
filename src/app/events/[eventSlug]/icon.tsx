/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Per-event favicon (#746 / #389 / #843 / #1752).
 *
 * Generates 32 / 192 / 512 PNGs from Event.logoUrl when set (square crop via
 * object-fit cover). Falls back to a letter mark from the event name.
 * No schema: source of truth is logoUrl (dedicated Event.faviconUrl deferred).
 *
 * Head `<link rel="icon">` for event pages is set by the event layout via
 * buildEventSegmentIcons — root Organization.faviconUrl would otherwise win.
 *
 * Lives at `src/app/events/[eventSlug]/` — **outside** the `(public)` route
 * group on purpose. Next hashes metadata-file URLs when a parent segment is a
 * route group (`icon-9d2qa4/[id]`), but Branding & Theme and
 * `buildEventSegmentIcons` emit `/events/{slug}/icon/32`. Putting this file
 * under `(public)` 404s those URLs (`x-matched-path: /_not-found`).
 *
 * Node, not Edge: this route queries Postgres for the event name, and since
 * Prisma 7 that query goes through the `pg` driver adapter, which needs Node
 * built-ins the Edge runtime does not provide.
 *
 * Edge was never actually buying anything here — the route was already doing a
 * database round-trip, so it could never be a pure edge-cached response. The
 * only way back to Edge would be a serverless HTTP driver (@prisma/adapter-neon),
 * which is not worth it for a 32px favicon.
 */
export const runtime = 'nodejs';

import {
  EVENT_ICON_SIZES,
  parseEventIconSizeId,
} from '@/lib/event-favicon';
import { renderEventIconResponse } from '@/lib/event-icon-response';

export const contentType = 'image/png';

export function generateImageMetadata() {
  return EVENT_ICON_SIZES.map((edge) => ({
    id: String(edge),
    size: { width: edge, height: edge },
    contentType: 'image/png' as const,
  }));
}

export default async function Icon({
  params,
  id,
}: {
  params: Promise<{ eventSlug: string }>;
  id: Promise<string>;
}) {
  const { eventSlug } = await params;
  const edge = parseEventIconSizeId(await id);
  return renderEventIconResponse({ eventSlug, edge });
}
