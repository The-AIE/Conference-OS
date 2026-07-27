/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Per-event Apple touch icon (180×180) (#746).
 * Same logo → square-crop pipeline as icon.tsx; separate file so Next injects
 * rel="apple-touch-icon" on public event pages.
 */

import { ImageResponse } from 'next/og';
import { prisma } from '@/lib/db';
import {
  FAVICON_SIZE_APPLE,
  absoluteFaviconSourceUrl,
  eventFaviconBackground,
  eventFaviconForeground,
  eventFaviconLetter,
  iconCornerRadius,
  letterFontSizeForIcon,
  resolveEventFaviconSource,
} from '@/lib/event-favicon';
import { resolvePublicAppOrigin } from '@/lib/public-app-url';

export const size = {
  width: FAVICON_SIZE_APPLE,
  height: FAVICON_SIZE_APPLE,
};
export const contentType = 'image/png';

async function preflightImageUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { next: { revalidate: 300 } });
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

export default async function AppleIcon({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const edge = FAVICON_SIZE_APPLE;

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
