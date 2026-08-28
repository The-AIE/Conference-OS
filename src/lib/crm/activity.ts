/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import { prisma } from "@/lib/db";
import { subjectKindWriteFields } from "@/lib/crm/registry";
import type { CrmSubjectKind } from "@prisma/client";

export interface RecordCrmActivityInput {
  eventId: string;
  subjectKind: CrmSubjectKind;
  subjectId: string;
  kind: string;
  summary: string;
  actorClerkId?: string | null;
  payload?: Record<string, string | number | boolean | null>;
}

/**
 * Persistence-only CRM activity writer.
 *
 * Authorization and event/organization resolution remain the responsibility
 * of the organizer and MCP entry points that call this function.
 */
export async function recordCrmActivity(input: RecordCrmActivityInput) {
  return prisma.crmActivity.create({
    data: {
      eventId: input.eventId,
      ...subjectKindWriteFields(input.subjectKind),
      subjectId: input.subjectId,
      kind: input.kind,
      summary: input.summary,
      actorClerkId: input.actorClerkId ?? null,
      payload: input.payload ?? undefined,
    },
  });
}
