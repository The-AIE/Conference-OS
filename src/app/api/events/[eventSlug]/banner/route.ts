/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from '@/lib/db';

/**
 * Some events store their banner as a base64 data URI. Inlined into an img
 * src, that cover ships inside the page HTML on every view. This serves the
 * same bytes as a cacheable image.
 *
 * Only events the public directory lists are served. An empty decode is a
 * 404: a matching prefix with no bytes is not an image.
 */
const DATA_URI = /^data:(image\/(?:png|jpe?g|webp|gif|avif));base64,([A-Za-z0-9+/=\s]+)$/i;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ eventSlug: string }> },
) {
  const { eventSlug } = await params;
  const event = await prisma.event.findFirst({
    where: {
      slug: eventSlug,
      status: { in: ['PUBLISHED', 'COMPLETED'] },
      OR: [{ visibility: null }, { visibility: 'PUBLIC' }],
    },
    select: { bannerUrl: true },
  });
  const match = event ? DATA_URI.exec(event.bannerUrl?.trim() ?? '') : null;
  if (!match) return new Response('Not found', { status: 404 });

  const body = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (body.length === 0) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(body), {
    headers: {
      'content-type': match[1].toLowerCase(),
      'content-length': String(body.length),
      'cache-control': 'public, max-age=300, s-maxage=300',
    },
  });
}
