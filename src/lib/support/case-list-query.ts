/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import type { SupportListState, SupportSortField } from '@/lib/support/queue-query';
import { isSupportCaseStatus } from '@/lib/support/status';
import { supportSlaBreachedSql } from '@/lib/support/sla-sql';

export const SUPPORT_CASE_LIST_LIMIT = 100;

const supportCaseListSelect = {
  id: true,
  number: true,
  subject: true,
  status: true,
  priority: true,
  fromEmail: true,
  fromName: true,
  assigneeClerkId: true,
  firstResponseAt: true,
  updatedAt: true,
  createdAt: true,
  tags: true,
  snoozedUntil: true,
  queue: { select: { id: true, name: true, slug: true } },
  _count: { select: { messages: true } },
} satisfies Prisma.SupportCaseSelect;

export type SupportCaseListRow = Prisma.SupportCaseGetPayload<{
  select: typeof supportCaseListSelect;
}>;

export type SupportCaseListInput = {
  eventId: string;
  queueId?: string;
  state: SupportListState;
  now: Date;
};

const sortExpressions: Record<SupportSortField, Prisma.Sql> = {
  number: Prisma.sql`c.number`,
  subject: Prisma.sql`c.subject`,
  fromEmail: Prisma.sql`c."fromEmail"`,
  status: Prisma.sql`c.status`,
  priority: Prisma.sql`c.priority`,
  assigneeClerkId: Prisma.sql`c."assigneeClerkId"`,
  updatedAt: Prisma.sql`c."updatedAt"`,
  createdAt: Prisma.sql`c."createdAt"`,
};

export function buildSupportCaseIdsQuery(
  input: SupportCaseListInput,
): Prisma.Sql {
  const { state, now } = input;
  const clauses: Prisma.Sql[] = [
    Prisma.sql`c."eventId" = ${input.eventId}`,
    Prisma.sql`q."eventId" = ${input.eventId}`,
  ];

  if (input.queueId) {
    clauses.push(Prisma.sql`c."queueId" = ${input.queueId}`);
  }

  if (state.status === 'open') {
    clauses.push(Prisma.sql`c.status IN ('OPEN', 'PENDING')`);
  } else if (state.status !== 'all' && isSupportCaseStatus(state.status)) {
    clauses.push(
      Prisma.sql`c.status = ${state.status}::"SupportCaseStatus"`,
    );
  }

  if (state.assignee === 'unassigned') {
    clauses.push(Prisma.sql`c."assigneeClerkId" IS NULL`);
  } else if (state.assignee !== 'all') {
    clauses.push(
      Prisma.sql`c."assigneeClerkId" = ${state.assignee}`,
    );
  }

  if (state.tag) {
    clauses.push(
      Prisma.sql`c.tags @> ARRAY[${state.tag.toLowerCase()}]::text[]`,
    );
  }

  if (state.snoozed === 'hide') {
    clauses.push(
      Prisma.sql`(c."snoozedUntil" IS NULL OR c."snoozedUntil" <= ${now})`,
    );
  } else if (state.snoozed === 'only') {
    clauses.push(Prisma.sql`c."snoozedUntil" > ${now}`);
  }

  if (state.priority === 'HIGH_OR_URGENT') {
    clauses.push(Prisma.sql`c.priority IN ('HIGH', 'URGENT')`);
  } else if (state.priority !== 'all') {
    clauses.push(
      Prisma.sql`c.priority = ${state.priority}::"SupportCasePriority"`,
    );
  }

  const breached = supportSlaBreachedSql(now);
  if (state.sla === 'breached') {
    clauses.push(breached);
  } else if (state.sla === 'not_breached') {
    clauses.push(Prisma.sql`NOT ${breached}`);
  }

  const direction = state.dir === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  const sortExpression = sortExpressions[state.sort];

  return Prisma.sql`
    SELECT c.id
    FROM "SupportCase" c
    INNER JOIN "SupportQueue" q ON q.id = c."queueId"
    WHERE ${Prisma.join(clauses, ' AND ')}
    ORDER BY ${sortExpression} ${direction}, c.id ASC
    LIMIT ${SUPPORT_CASE_LIST_LIMIT}
  `;
}

/** Query only bounded IDs in SQL, then hydrate the existing Prisma row shape. */
export async function loadSupportCaseList(
  input: SupportCaseListInput,
): Promise<SupportCaseListRow[]> {
  const rawIds = await prisma.$queryRaw<Array<{ id: string }>>(
    buildSupportCaseIdsQuery(input),
  );
  const ids = rawIds.slice(0, SUPPORT_CASE_LIST_LIMIT).map((row) => row.id);
  if (ids.length === 0) return [];

  const rows = await prisma.supportCase.findMany({
    where: { eventId: input.eventId, id: { in: ids } },
    take: SUPPORT_CASE_LIST_LIMIT,
    select: supportCaseListSelect,
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids
    .map((id) => byId.get(id))
    .filter((row): row is SupportCaseListRow => Boolean(row));
}
