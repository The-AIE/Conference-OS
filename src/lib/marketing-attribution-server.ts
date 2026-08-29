/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { cookies } from "next/headers";
import { prisma } from "@/lib/db";
import {
  mergeClickIdsOntoAttribution,
  registrationAttributionDataFromCookies,
  type UtmTouchInput,
} from "@/lib/marketing-attribution";

export async function registrationAttributionData(
  current: UtmTouchInput | undefined,
  eventId: string,
) {
  const cookieStore = await cookies();
  const fromCookies = registrationAttributionDataFromCookies(
    (name) => cookieStore.get(name)?.value,
    current,
  );
  const visitorId = fromCookies.attributionVisitorId;
  if (!visitorId) return fromCookies;

  // Visitor cookies are site-wide; click IDs must come only from this
  // event's PageViews so a paid click on event A cannot attach to event B.
  const views = await prisma.pageView.findMany({
    where: {
      visitorId,
      eventId,
    },
    // Deterministic tie-break for same-millisecond views (Codex review, #1722):
    // clickIdsFromPageViews treats array position as first/last touch.
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      createdAt: true,
      gclid: true,
      gbraid: true,
      wbraid: true,
      fbclid: true,
      msclkid: true,
      keyword: true,
    },
  });
  return mergeClickIdsOntoAttribution(fromCookies, views);
}
