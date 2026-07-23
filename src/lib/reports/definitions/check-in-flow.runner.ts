/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import { buildCheckInFlowRows } from "../ops-aggregation";
import { finalize, QUERY_LIMIT } from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";

const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  const dayFilter = filters.day || undefined;

  const checkIns = await prisma.registration.findMany({
    where: {
      eventId,
      checkInAt: { not: null },
      status: { not: "CANCELLED" },
    },
    orderBy: [{ checkInAt: "asc" }, { id: "asc" }],
    take: QUERY_LIMIT,
    select: { id: true, checkInAt: true },
  });

  const rows = buildCheckInFlowRows(
    checkIns
      .filter(
        (registration): registration is { id: string; checkInAt: Date } =>
          registration.checkInAt != null
      )
      .map((registration) => ({
        id: registration.id,
        checkInAt: registration.checkInAt,
      })),
    timezone,
    dayFilter
  );

  return finalize(rows, checkIns.length > REPORT_EXPORT_LIMIT);
};

export default runner;
