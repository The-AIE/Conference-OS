/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import {
  checkInWhere,
  dt,
  finalize,
  QUERY_LIMIT,
} from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";


const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  const registrations = await prisma.registration.findMany({
    where: {
      eventId,
      status: { not: "CANCELLED" },
      ...checkInWhere(filters.checkedIn),
      ticketType: { is: { isVendor: true } },
    },
    orderBy: [{ organization: "asc" }, { lastName: "asc" }, { id: "asc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      organization: true,
      jobTitle: true,
      status: true,
      checkInAt: true,
      ticketType: { select: { name: true } },
    },
  });

  return finalize(
    registrations.map((registration) => ({
      __rowId: registration.id,
      company: registration.organization ?? "",
      firstName: registration.firstName,
      lastName: registration.lastName,
      email: registration.email,
      phone: registration.phone ?? "",
      jobTitle: registration.jobTitle ?? "",
      ticketType: registration.ticketType.name,
      status: registration.status,
      checkedIn: registration.checkInAt ? "Yes" : "No",
      checkInAt: dt(registration.checkInAt, timezone),
    })),
    registrations.length > REPORT_EXPORT_LIMIT
  );
};

export default runner;
