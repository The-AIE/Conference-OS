/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";

import { prisma } from "@/lib/db";
import {
  buildSpecialNeedsRows,
  type NeedCategory,
} from "../ops-aggregation";
import { openRegistrationAnswerForReport } from "@/lib/registration-answer-encryption";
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
      registrationId: true,
      questionId: true,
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
      value: openRegistrationAnswerForReport(answer.value, answer),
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
