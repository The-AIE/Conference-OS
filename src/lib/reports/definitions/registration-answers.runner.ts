/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";

import { prisma } from "@/lib/db";
import {
  andRegistrationWhere,
  dt,
  finalize,
  QUERY_LIMIT,
  resolveSavedSegmentWhere,
} from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";
import { openRegistrationAnswerForReport } from "@/lib/registration-answer-encryption";


const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  const segmentWhere = await resolveSavedSegmentWhere(
    eventId,
    filters.savedSegmentId
  );
  const answers = await prisma.registrationAnswer.findMany({
    where: {
      registration: andRegistrationWhere({ eventId }, segmentWhere),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: QUERY_LIMIT,
    include: {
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
  return finalize(
    answers.map((answer) => ({
      __rowId: answer.id,
      firstName: answer.registration.firstName,
      lastName: answer.registration.lastName,
      email: answer.registration.email,
      ticketType: answer.registration.ticketType.name,
      question: answer.question.label,
      answer: (() => {
        const opened = openRegistrationAnswerForReport(answer.value, answer);
        return Array.isArray(opened)
          ? opened.join("; ")
          : String(opened ?? "");
      })(),
      answeredAt: dt(answer.createdAt, timezone),
    })),
    answers.length > REPORT_EXPORT_LIMIT
  );
};

export default runner;
