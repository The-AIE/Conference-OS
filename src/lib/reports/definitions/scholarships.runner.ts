/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import type {
  ScholarshipCategory,
  ScholarshipStatus,
} from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  dt,
  finalize,
  QUERY_LIMIT,
} from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";


const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  const applications = await prisma.scholarshipApplication.findMany({
    where: {
      eventId,
      ...(filters.status
        ? { status: filters.status as ScholarshipStatus }
        : {}),
      ...(filters.category
        ? { category: filters.category as ScholarshipCategory }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      organization: true,
      category: true,
      status: true,
      careerSituation: true,
      createdAt: true,
    },
  });

  return finalize(
    applications.map((application) => ({
      __rowId: application.id,
      firstName: application.firstName,
      lastName: application.lastName,
      email: application.email,
      organization: application.organization ?? "",
      category: application.category,
      status: application.status,
      careerSituation: application.careerSituation,
      appliedAt: dt(application.createdAt, timezone),
    })),
    applications.length > REPORT_EXPORT_LIMIT
  );
};

export default runner;
