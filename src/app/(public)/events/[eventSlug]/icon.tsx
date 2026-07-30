/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Per-event favicon (#746 / #389 / #843).
 *
 * Generates 32 / 192 / 512 PNGs from Event.logoUrl when set (square crop via
 * object-fit cover). Falls back to a letter mark from the event name.
 * No schema: source of truth is logoUrl (dedicated Event.faviconUrl deferred).
 *
 * Head `<link rel="icon">` for event pages is set by the event layout via
 * buildEventSegmentIcons — root Organization.faviconUrl would otherwise win.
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

import { ImageResponse } from 'next/og';
import { prisma } from '@/lib/db';
import {
  EVENT_ICON_SIZES,
  absoluteFaviconSourceUrl,
  eventFaviconBackground,
  eventFaviconForeground,
  eventFaviconLetter,
  iconCornerRadius,
  letterFontSizeForIcon,
  parseEventIconSizeId,
  resolveEventFaviconSource,
} from '@/lib/event-favicon';
import { resolvePublicAppOrigin } from '@/lib/public-app-url';

export const contentType = 'image/png';

export function generateImageMetadata() {
  return EVENT_ICON_SIZES.map((edge) => ({
    id: String(edge),
    size: { width: edge, height: edge },
    contentType: 'image/png' as const,
  }));
}

type EventIconRow = {
  name: string;
  logoUrl: string | null;
  themeDarkBg: string | null;
  themePrimaryColor: string | null;
};

async function loadEvent(eventSlug: string): Promise<EventIconRow | null> {
  return prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      name: true,
      logoUrl: true,
      themeDarkBg: true,
      themePrimaryColor: true,
    },
  });
}

/**
 * Prefetch logo so a 404 / non-image never breaks ImageResponse.
 * External organizer-supplied CDN URLs are allowed (unlike speaker portraits).
 */
async function preflightImageUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      // Icons are revalidated by the segment; cache aggressively at the edge.
      next: { revalidate: 300 },
    });
    if (!res.ok) return null;
    const contentType = (res.headers.get('content-type') || '')
      .split(';')[0]
      ?.trim()
      .toLowerCase();
    if (!contentType || !contentType.startsWith('image/')) return null;
    return url;
  } catch {
    return null;
  }
}

export default async function Icon({
  params,
  id,
}: {
  params: Promise<{ eventSlug: string }>;
  id: Promise<string>;
}) {
  const { eventSlug } = await params;
  const sizeId = await id;
  const edge = parseEventIconSizeId(sizeId);
  const size = { width: edge, height: edge };

  const event = await loadEvent(eventSlug);
  const bg = eventFaviconBackground(event?.themeDarkBg);
  const fg = eventFaviconForeground(event?.themePrimaryColor);
  const letter = eventFaviconLetter(event?.name);
  const radius = iconCornerRadius(edge);
  const fontSize = letterFontSizeForIcon(edge);

  const origin = resolvePublicAppOrigin();
  const source = resolveEventFaviconSource({ logoUrl: event?.logoUrl });
  const absolute = source ? absoluteFaviconSourceUrl(source, origin) : null;
  const logoSrc = absolute ? await preflightImageUrl(absolute) : null;

  if (logoSrc) {
    // Square tile: cover-crop the logo so wide wordmarks still fill the tab.
    return new ImageResponse(
      (
        <div
          style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: bg,
            borderRadius: radius,
            overflow: 'hidden',
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- Satori requires plain img */}
          <img
            src={logoSrc}
            alt=""
            width={edge}
            height={edge}
            style={{
              width: edge,
              height: edge,
              objectFit: 'cover',
            }}
          />
        </div>
      ),
      { ...size }
    );
  }

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: bg,
          borderRadius: radius,
          color: fg,
          fontSize,
          fontWeight: 700,
          fontFamily: 'sans-serif',
        }}
      >
        {letter}
      </div>
    ),
    { ...size }
  );
}
