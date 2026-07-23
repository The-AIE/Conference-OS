/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import { buildNoShowRows } from "../ops-aggregation";
import { finalize, QUERY_LIMIT } from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";

const runner: ReportRunner = async ({ eventId, filters }) => {
  const [tickets, registrationGroups, noShowGroups] = await Promise.all([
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
        checkInAt: null,
      },
      _count: { _all: true },
    }),
  ]);

  const registrationMap = new Map(
    registrationGroups.map((group) => [group.ticketTypeId, group._count._all])
  );
  const noShowMap = new Map(
    noShowGroups.map((group) => [group.ticketTypeId, group._count._all])
  );

  const rows = buildNoShowRows(
    tickets,
    registrationMap,
    noShowMap,
    filters.kind || undefined
  );

  return finalize(rows, tickets.length > REPORT_EXPORT_LIMIT);
};

export default runner;
