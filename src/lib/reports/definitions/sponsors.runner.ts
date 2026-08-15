/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import {
  finalize,
  QUERY_LIMIT,
  usd,
} from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";
import {
  PRIMARY_CONTACTS_SELECT,
  primaryFromSponsor,
} from "@/lib/org-partner-contacts";


const runner: ReportRunner = async ({ eventId, filters }) => {
  const list = await prisma.eventSponsor.findMany({
    where: {
      eventId,
      ...(filters.paid ? { paid: filters.paid === "Yes" } : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      paid: true,
      boothNumber: true,
      sponsor: {
        select: {
          companyName: true,
          contactName: true,
          contactEmail: true,
          contactPhone: true,
          website: true,
          ...PRIMARY_CONTACTS_SELECT,
        },
      },
      tier: { select: { name: true, price: true } },
    },
  });

  return finalize(
    list.map((eventSponsor) => ({
      __rowId: eventSponsor.id,
      __committedValueCents: eventSponsor.tier.price,
      company: eventSponsor.sponsor.companyName,
      tier: eventSponsor.tier.name,
      value: usd(eventSponsor.tier.price),
      paid: eventSponsor.paid ? "Yes" : "No",
      booth: eventSponsor.boothNumber ?? "",
      contactName: primaryFromSponsor(eventSponsor.sponsor).name,
      contactEmail: primaryFromSponsor(eventSponsor.sponsor).email,
      contactPhone: eventSponsor.sponsor.contactPhone ?? "",
      website: eventSponsor.sponsor.website ?? "",
    })),
    list.length > REPORT_EXPORT_LIMIT
  );
};

export default runner;
