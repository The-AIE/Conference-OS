/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import type {
  RegistrationStatus,
} from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  andRegistrationWhere,
  checkInWhere,
  dt,
  finalize,
  QUERY_LIMIT,
  resolveSavedSegmentWhere,
} from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";


const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  const segmentWhere = await resolveSavedSegmentWhere(
    eventId,
    filters.savedSegmentId
  );
  const registrations = await prisma.registration.findMany({
    where: andRegistrationWhere(
      {
        eventId,
        ...(filters.status
          ? { status: filters.status as RegistrationStatus }
          : {}),
        ...checkInWhere(filters.checkedIn),
      },
      segmentWhere
    ),
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      organization: true,
      jobTitle: true,
      status: true,
      checkInAt: true,
      createdAt: true,
      ticketType: { select: { name: true, isVendor: true } },
    },
  });

  return finalize(
    registrations.map((registration) => ({
      __rowId: registration.id,
      __isVendor: registration.ticketType.isVendor === true ? "Yes" : "No",
      firstName: registration.firstName,
      lastName: registration.lastName,
      email: registration.email,
      organization: registration.organization ?? "",
      jobTitle: registration.jobTitle ?? "",
      ticketType: registration.ticketType.name,
      status: registration.status,
      checkedIn: registration.checkInAt ? "Yes" : "No",
      checkInAt: dt(registration.checkInAt, timezone),
      registeredAt: dt(registration.createdAt, timezone),
    })),
    registrations.length > REPORT_EXPORT_LIMIT
  );
};

export default runner;
