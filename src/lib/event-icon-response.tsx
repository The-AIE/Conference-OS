/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared logo → square-crop icon pipeline behind the per-event `icon` and
 * `apple-icon` routes (#746): theme colours, logo preflight, and the letter-mark
 * fallback live here so both routes stay a size declaration plus one call.
 */

import { ImageResponse } from 'next/og';
import { prisma } from '@/lib/db';
import {
  absoluteFaviconSourceUrl,
  eventFaviconBackground,
  eventFaviconForeground,
  eventFaviconLetter,
  iconCornerRadius,
  letterFontSizeForIcon,
  resolveEventFaviconSource,
} from '@/lib/event-favicon';
import { resolvePublicAppOrigin } from '@/lib/public-app-url';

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

export async function renderEventIconResponse({
  eventSlug,
  edge,
}: {
  eventSlug: string;
  edge: number;
}): Promise<ImageResponse> {
  const size = { width: edge, height: edge };
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      name: true,
      logoUrl: true,
      themeDarkBg: true,
      themePrimaryColor: true,
    },
  });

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
