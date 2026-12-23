/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Render 32, 192, and 512 pixel icons from Event.logoUrl or an event-name letter fallback using
 * Node for Prisma's pg adapter. Keep this route outside the public group and have the event layout
 * set icons through buildEventSegmentIcons, preserving /events/{slug}/icon/32 instead of a hashed
 * metadata URL or the organization icon.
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
