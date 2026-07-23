/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import {
  dt,
  finalize,
  QUERY_LIMIT,
  usd,
} from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";


const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  const tickets = await prisma.sponsorCompTicket.findMany({
    where: {
      eventId,
      ...(filters.status ? { status: filters.status as "ALLOCATED" | "SENT" | "CLAIMED" | "REVOKED" } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      status: true,
      claimedByEmail: true,
      claimedByRegistrationId: true,
      ticketTypeId: true,
      claimTokenExpiresAt: true,
      createdAt: true,
      eventSponsor: {
        select: {
          sponsor: { select: { companyName: true } },
          tier: { select: { name: true } },
        },
      },
    },
  });

  const regIds = tickets
    .map((t) => t.claimedByRegistrationId)
    .filter((id): id is string => Boolean(id));
  const ticketTypeIds = [
    ...new Set(
      tickets.map((t) => t.ticketTypeId).filter((id): id is string => Boolean(id))
    ),
  ];

  const [registrations, ticketTypes] = await Promise.all([
    regIds.length
      ? prisma.registration.findMany({
          where: { id: { in: regIds } },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            status: true,
            paidAmountCents: true,
            checkInAt: true,
          },
        })
      : Promise.resolve([]),
    ticketTypeIds.length
      ? prisma.ticketType.findMany({
          where: { id: { in: ticketTypeIds } },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
  ]);

  const regMap = new Map(registrations.map((r) => [r.id, r]));
  const ttMap = new Map(ticketTypes.map((t) => [t.id, t.name]));

  return finalize(
    tickets.map((t) => {
      const reg = t.claimedByRegistrationId
        ? regMap.get(t.claimedByRegistrationId)
        : null;
      return {
        __rowId: t.id,
        company: t.eventSponsor.sponsor.companyName,
        tier: t.eventSponsor.tier.name,
        status: t.status,
        ticketType: t.ticketTypeId ? ttMap.get(t.ticketTypeId) ?? "" : "",
        claimedByEmail: t.claimedByEmail ?? reg?.email ?? "",
        attendeeName: reg ? `${reg.firstName} ${reg.lastName}`.trim() : "",
        registrationStatus: reg?.status ?? "",
        paidAmount: reg ? usd(reg.paidAmountCents ?? 0) : usd(0),
        isPaid: "No",
        checkedIn: reg?.checkInAt ? "Yes" : "No",
        expiresAt: dt(t.claimTokenExpiresAt, timezone),
        allocatedAt: dt(t.createdAt, timezone),
      };
    }),
    tickets.length > REPORT_EXPORT_LIMIT
  );
};

export default runner;
