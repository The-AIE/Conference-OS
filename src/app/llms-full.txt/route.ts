/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';

import { prisma } from "@/lib/db";
import { resolvePublicAppOrigin } from "@/lib/public-app-url";
import { buildLlmsFull } from "@/lib/llms-full";
import { createPageFetcher } from "@/lib/llms-full-fetch";

export const revalidate = 3600;
export const maxDuration = 60;

const TEXT_HEADERS = {
  "Content-Type": "text/plain; charset=utf-8",
  "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
};

export async function GET(): Promise<Response> {
  const origin = resolvePublicAppOrigin();

  try {
    // Same population as sitemap.xml: public events, including COMPLETED past
    // events (the 2025 and 2026 archives).
    const rows = await prisma.event.findMany({
      where: {
        status: { in: ["PUBLISHED", "COMPLETED"] },
        ...publicEventListingWhere(),
      },
      orderBy: { startDate: "asc" },
      select: { name: true, slug: true },
    });

    // The platform path serves every event, custom domain or not.
    const events = rows.map((row) => ({
      name: row.name,
      url: `${origin}/events/${row.slug}`,
    }));

    const body = await buildLlmsFull({ origin, events, fetchPage: createPageFetcher(origin) });
    return new Response(body, { headers: TEXT_HEADERS });
  } catch {
    // eslint-disable-next-line no-console -- the failure log is asserted by tests.
    console.error("[llms-full] Build failed.");
    return new Response("llms-full.txt is temporarily unavailable.\n", {
      status: 503,
      headers: { ...TEXT_HEADERS, "Cache-Control": "no-store" },
    });
  }
}
