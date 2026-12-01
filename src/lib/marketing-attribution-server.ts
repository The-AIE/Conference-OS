/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { MARKETING_CONSENT_RESET_KEY, hasMarketingConsent } from "@/lib/marketing-consent-contract";
import "server-only";

import { cookies, headers } from "next/headers";
import { prisma } from "@/lib/db";
import {
  mergeClickIdsOntoAttribution,
  registrationAttributionDataFromCookies,
  type RegistrationAttributionData,
  type UtmTouchInput,
} from "@/lib/marketing-attribution";

export async function registrationAttributionData(
  current: UtmTouchInput | undefined,
  eventId: string,
): Promise<Partial<RegistrationAttributionData>> {
  // Re-check at registration, even when a previous visit was consented.
  if (
    !hasMarketingConsent((await headers()).get("cookie"))
  ) {
    return {};
  }

  const cookieStore = await cookies();
  if (cookieStore.get(MARKETING_CONSENT_RESET_KEY)) return {};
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
    // Break equal-timestamp page views by ID because clickIdsFromPageViews derives first and last touch
    // from array order.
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
