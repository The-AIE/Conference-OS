/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import {
  buildSpecialNeedsRows,
  type NeedCategory,
} from "../ops-aggregation";
import { openRegistrationAnswerValue } from "@/lib/registration-answer-encryption";
import { finalize, QUERY_LIMIT } from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";

const runner: ReportRunner = async ({ eventId, filters }) => {
  const answers = await prisma.registrationAnswer.findMany({
    where: {
      registration: {
        eventId,
        status: { not: "CANCELLED" },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: QUERY_LIMIT,
    select: {
      id: true,
      value: true,
      question: { select: { label: true } },
      registration: {
        select: {
          firstName: true,
          lastName: true,
          email: true,
          ticketType: { select: { name: true } },
        },
      },
    },
  });

  const categoryFilter = filters.category as NeedCategory | undefined;

  const rows = buildSpecialNeedsRows(
    answers.map((answer) => ({
      id: answer.id,
      value: openRegistrationAnswerValue(answer.value),
      questionLabel: answer.question.label,
      firstName: answer.registration.firstName,
      lastName: answer.registration.lastName,
      email: answer.registration.email,
      ticketTypeName: answer.registration.ticketType.name,
    })),
    categoryFilter
  );

  return finalize(rows, answers.length > REPORT_EXPORT_LIMIT);
};

export default runner;
