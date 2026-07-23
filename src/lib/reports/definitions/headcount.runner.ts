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
} from "../runner-utils";
import { REPORT_EXPORT_LIMIT, type ReportRow } from "../types";
import type { ReportRunner } from "../runner-types";


const runner: ReportRunner = async ({ eventId, filters }) => {
  const [tickets, registrationGroups, checkedInGroups] = await Promise.all([
    prisma.ticketType.findMany({
      where: { eventId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: QUERY_LIMIT,
      select: { id: true, name: true, isVendor: true, isVirtual: true },
    }),
    prisma.registration.groupBy({
      by: ["ticketTypeId"],
      where: { eventId, status: { not: "CANCELLED" } },
      _count: { _all: true },
    }),
    prisma.registration.groupBy({
      by: ["ticketTypeId"],
      where: {
        eventId,
        status: { not: "CANCELLED" },
        checkInAt: { not: null },
      },
      _count: { _all: true },
    }),
  ]);
  const registrationMap = new Map(
    registrationGroups.map((group) => [group.ticketTypeId, group._count._all])
  );
  const checkedInMap = new Map(
    checkedInGroups.map((group) => [group.ticketTypeId, group._count._all])
  );

  const rows: ReportRow[] = tickets.map((ticket) => {
    const registered = registrationMap.get(ticket.id) ?? 0;
    const checkedIn = checkedInMap.get(ticket.id) ?? 0;
    const kind =
      ticket.isVendor === true
        ? "Vendor"
        : ticket.isVirtual
          ? "Virtual"
          : "Attendee";
    const rate =
      registered > 0 ? Math.round((checkedIn / registered) * 100) : 0;
    return {
      __rowId: ticket.id,
      class: ticket.name,
      kind,
      registered,
      checkedIn,
      notCheckedIn: Math.max(0, registered - checkedIn),
      checkInRate: `${rate}%`,
    };
  });

  const filtered = filters.kind
    ? rows.filter((row) => row.kind === filters.kind)
    : rows;
  return finalize(filtered, tickets.length > REPORT_EXPORT_LIMIT);
};

export default runner;
