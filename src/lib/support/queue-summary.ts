/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  supportSlaBreachedSql,
  supportSlaDueAtSql,
} from '@/lib/support/sla-sql';

export const SUPPORT_HIGH_PRIORITY_LIMIT = 20;

type CountValue = number | bigint;

type QueueSummaryRow = {
  id: string;
  name: string;
  slug: string;
  isDefault: boolean;
  slaMinutes: number | null;
  inboundAddress: string | null;
  sortOrder: number;
  openCount: CountValue;
  unassignedCount: CountValue;
  highUrgentCount: CountValue;
  breachedCount: CountValue;
};

type HighPriorityRow = {
  id: string;
  number: number;
  subject: string;
  status: string;
  priority: 'HIGH' | 'URGENT';
  fromEmail: string;
  fromName: string | null;
  createdAt: Date;
  queueId: string;
  queueName: string;
  queueSlug: string;
  slaDueAt: Date | null;
  breached: boolean;
};

export type SupportQueueSummary = Omit<
  QueueSummaryRow,
  'openCount' | 'unassignedCount' | 'highUrgentCount' | 'breachedCount'
> & {
  openCount: number;
  unassignedCount: number;
  highUrgentCount: number;
  breachedCount: number;
};

export type SupportHighPriorityCase = HighPriorityRow;

export type SupportQueueOverview = {
  queues: SupportQueueSummary[];
  highPriorityCases: SupportHighPriorityCase[];
};

function countNumber(value: CountValue): number {
  const count = typeof value === 'bigint' ? Number(value) : value;
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error('Support queue aggregate returned an invalid count');
  }
  return count;
}

/**
 * Fixed two-query service: one aggregate over all queues (including empty
 * queues), plus one database-bounded global HIGH/URGENT list.
 */
export async function loadSupportQueueOverview(
  eventId: string,
  now: Date,
): Promise<SupportQueueOverview> {
  const breached = supportSlaBreachedSql(now);
  const dueAt = supportSlaDueAtSql();

  const [queueRows, highPriorityRows] = await Promise.all([
    prisma.$queryRaw<QueueSummaryRow[]>(Prisma.sql`
      SELECT
        q.id,
        q.name,
        q.slug,
        q."isDefault",
        q."slaMinutes",
        q."inboundAddress",
        q."sortOrder",
        COUNT(c.id) FILTER (
          WHERE c.status IN ('OPEN', 'PENDING')
        )::int AS "openCount",
        COUNT(c.id) FILTER (
          WHERE c.status IN ('OPEN', 'PENDING')
            AND c."assigneeClerkId" IS NULL
        )::int AS "unassignedCount",
        COUNT(c.id) FILTER (
          WHERE c.status IN ('OPEN', 'PENDING')
            AND c.priority IN ('HIGH', 'URGENT')
        )::int AS "highUrgentCount",
        COUNT(c.id) FILTER (WHERE ${breached})::int AS "breachedCount"
      FROM "SupportQueue" q
      LEFT JOIN "SupportCase" c
        ON c."queueId" = q.id
        AND c."eventId" = ${eventId}
      WHERE q."eventId" = ${eventId}
      GROUP BY q.id
      ORDER BY q."sortOrder" ASC, q.name ASC, q.id ASC
    `),
    prisma.$queryRaw<HighPriorityRow[]>(Prisma.sql`
      SELECT
        c.id,
        c.number,
        c.subject,
        c.status::text AS status,
        c.priority::text AS priority,
        c."fromEmail",
        c."fromName",
        c."createdAt",
        q.id AS "queueId",
        q.name AS "queueName",
        q.slug AS "queueSlug",
        ${dueAt} AS "slaDueAt",
        ${breached} AS breached
      FROM "SupportCase" c
      INNER JOIN "SupportQueue" q ON q.id = c."queueId"
      WHERE c."eventId" = ${eventId}
        AND q."eventId" = ${eventId}
        AND c.status IN ('OPEN', 'PENDING')
        AND c.priority IN ('HIGH', 'URGENT')
      ORDER BY
        CASE c.priority WHEN 'URGENT' THEN 0 ELSE 1 END ASC,
        CASE WHEN ${breached} THEN 0 ELSE 1 END ASC,
        c."createdAt" ASC,
        c.id ASC
      LIMIT ${SUPPORT_HIGH_PRIORITY_LIMIT}
    `),
  ]);

  return {
    queues: queueRows.map((row) => ({
      ...row,
      openCount: countNumber(row.openCount),
      unassignedCount: countNumber(row.unassignedCount),
      highUrgentCount: countNumber(row.highUrgentCount),
      breachedCount: countNumber(row.breachedCount),
    })),
    // Keep the application boundary defensive even if a test double or future
    // query edit violates the SQL LIMIT.
    highPriorityCases: highPriorityRows.slice(0, SUPPORT_HIGH_PRIORITY_LIMIT),
  };
}
