/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';

import { prisma } from "@/lib/db";
import { CACHEABLE_EVENT_BANNER_DATA_URI } from "@/lib/event-card-presentation";

/**
 * Some events store their banner as a base64 `data:` URI. Inlined into an
 * img src, that cover ships inside the page HTML on every view. This serves
 * the same bytes as a normal, cacheable image.
 *
 * Only events the public directory lists are served: published or completed,
 * and not a private (unlisted) event. A missing event and a banner that is
 * not an allowlisted data URI are 404. A database error is not caught, so
 * it is not turned into a 200 or a 404. The route does not fetch remote URLs.
 *
 * Limit: cache-control is five minutes with no stale-while-revalidate window.
 * A banner can keep being served that long after the event is made private
 * or unpublished, because the visibility check runs only on a cache miss.
 * Limit: the bytes are not sniffed. The stored type must match the allowlist;
 * the decoded payload is whatever was saved under that type.
 */
const BANNER_CACHE_CONTROL = "public, max-age=300, s-maxage=300";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ eventSlug: string }> },
) {
  const { eventSlug } = await params;
  const event = await prisma.event.findFirst({
    where: {
      slug: eventSlug,
      status: { in: ["PUBLISHED", "COMPLETED"] },
      ...publicEventListingWhere(),
    },
    select: { bannerUrl: true },
  });
  const trimmed = event?.bannerUrl?.trim() ?? "";
  const match = CACHEABLE_EVENT_BANNER_DATA_URI.exec(trimmed);
  if (!match) return new Response("Not found", { status: 404 });

  const contentType = match[1].toLowerCase();
  const body = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
  return new Response(body, {
    headers: {
      "content-type": contentType,
      "content-length": String(body.length),
      "cache-control": BANNER_CACHE_CONTROL,
    },
  });
}
