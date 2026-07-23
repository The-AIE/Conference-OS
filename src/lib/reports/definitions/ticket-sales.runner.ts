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


const runner: ReportRunner = async ({ eventId }) => {
  // Sponsor comps (#139) occupy inventory but are unpaid — exclude them from
  // sold counts / face value so paid revenue is not inflated.
  const sponsorCompRegs = await prisma.sponsorCompTicket.findMany({
    where: {
      eventId,
      status: "CLAIMED",
      claimedByRegistrationId: { not: null },
    },
    select: { claimedByRegistrationId: true },
  });
  const excludeIds = sponsorCompRegs
    .map((r) => r.claimedByRegistrationId)
    .filter((id): id is string => Boolean(id));

  const [tickets, grouped] = await Promise.all([
    prisma.ticketType.findMany({
      where: { eventId },
      orderBy: [{ price: "asc" }, { id: "asc" }],
      take: QUERY_LIMIT,
      select: { id: true, name: true, price: true, quantity: true },
    }),
    prisma.registration.groupBy({
      by: ["ticketTypeId"],
      where: {
        eventId,
        status: { in: ["CONFIRMED", "CHECKED_IN"] },
        ...(excludeIds.length > 0 ? { id: { notIn: excludeIds } } : {}),
      },
      _count: { _all: true },
    }),
  ]);
  const soldMap = new Map(
    grouped.map((group) => [group.ticketTypeId, group._count._all])
  );

  return finalize(
    tickets.map((ticket) => {
      const sold = soldMap.get(ticket.id) ?? 0;
      const grossFaceValueCents = sold * ticket.price;
      const percentSold =
        ticket.quantity > 0 ? Math.round((sold / ticket.quantity) * 100) : 0;
      return {
        __rowId: ticket.id,
        __grossFaceValueCents: grossFaceValueCents,
        ticketType: ticket.name,
        price: usd(ticket.price),
        sold,
        quantity: ticket.quantity,
        remaining: Math.max(0, ticket.quantity - sold),
        percentSold: `${percentSold}%`,
        grossFaceValue: usd(grossFaceValueCents),
      };
    }),
    tickets.length > REPORT_EXPORT_LIMIT
  );
};

export default runner;
