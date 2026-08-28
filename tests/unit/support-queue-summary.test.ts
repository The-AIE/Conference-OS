/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { queryRaw } = vi.hoisted(() => ({ queryRaw: vi.fn() }));

vi.mock('@/lib/db', () => ({ prisma: { $queryRaw: queryRaw } }));

import {
  loadSupportQueueOverview,
  SUPPORT_HIGH_PRIORITY_LIMIT,
} from '@/lib/support/queue-summary';

function sqlText(sql: { strings: readonly string[] }): string {
  return sql.strings.join('?').replace(/\s+/g, ' ').trim();
}

describe('support queue overview query (#1602)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('maps zero-count queues and defensively caps the global panel at 20', async () => {
    queryRaw
      .mockResolvedValueOnce([
        {
          id: 'q-empty',
          name: 'General',
          slug: 'general',
          isDefault: true,
          slaMinutes: 240,
          inboundAddress: null,
          sortOrder: 10,
          openCount: BigInt(0),
          unassignedCount: 0,
          highUrgentCount: BigInt(0),
          breachedCount: 0,
        },
      ])
      .mockResolvedValueOnce(
        Array.from({ length: 25 }, (_, index) => ({
          id: `case-${index}`,
          number: index + 1,
          subject: `Case ${index}`,
          status: 'OPEN',
          priority: 'URGENT',
          fromEmail: 'requester@example.com',
          fromName: null,
          createdAt: new Date('2026-08-28T10:00:00.000Z'),
          queueId: 'q-empty',
          queueName: 'General',
          queueSlug: 'general',
          slaDueAt: new Date('2026-08-28T11:00:00.000Z'),
          breached: true,
        })),
      );

    const result = await loadSupportQueueOverview(
      'event-1',
      new Date('2026-08-28T12:00:00.000Z'),
    );

    expect(result.queues[0]).toEqual(
      expect.objectContaining({
        id: 'q-empty',
        openCount: 0,
        unassignedCount: 0,
        highUrgentCount: 0,
        breachedCount: 0,
      }),
    );
    expect(result.highPriorityCases).toHaveLength(
      SUPPORT_HIGH_PRIORITY_LIMIT,
    );
  });

  it('uses fixed event-scoped aggregate and bounded deterministic panel queries', async () => {
    queryRaw.mockResolvedValue([]);
    const now = new Date('2026-08-28T12:00:00.000Z');

    await loadSupportQueueOverview('event-1', now);

    expect(queryRaw).toHaveBeenCalledTimes(2);
    const aggregateSql = queryRaw.mock.calls[0][0] as {
      strings: readonly string[];
      values: unknown[];
    };
    const panelSql = queryRaw.mock.calls[1][0] as {
      strings: readonly string[];
      values: unknown[];
    };
    const aggregateText = sqlText(aggregateSql);
    const panelText = sqlText(panelSql);

    expect(aggregateText).toContain('LEFT JOIN "SupportCase"');
    expect(aggregateText).toContain('COUNT(c.id) FILTER');
    expect(aggregateText).toContain('GROUP BY q.id');
    expect(aggregateText).toContain('c.status = \'OPEN\'');
    expect(aggregateText).toContain('<= ?');
    expect(aggregateSql.values.filter((value) => value === 'event-1')).toHaveLength(2);
    expect(aggregateSql.values).toContain(now);

    expect(panelText).toContain("CASE c.priority WHEN 'URGENT' THEN 0 ELSE 1 END");
    expect(panelText).toContain('CASE WHEN');
    expect(panelText).toContain('c."createdAt" ASC');
    expect(panelText).toContain('c.id ASC');
    expect(panelText).toContain('LIMIT ?');
    expect(panelSql.values).toContain(SUPPORT_HIGH_PRIORITY_LIMIT);
    expect(panelSql.values.filter((value) => value === 'event-1')).toHaveLength(2);
    expect(panelSql.values.filter((value) => value === now).length).toBeGreaterThan(0);
  });

  it('fails closed when an aggregate count cannot be represented safely', async () => {
    queryRaw
      .mockResolvedValueOnce([
        {
          id: 'q-bad',
          name: 'Bad',
          slug: 'bad',
          isDefault: false,
          slaMinutes: null,
          inboundAddress: null,
          sortOrder: 1,
          openCount: Number.NaN,
          unassignedCount: 0,
          highUrgentCount: 0,
          breachedCount: 0,
        },
      ])
      .mockResolvedValueOnce([]);

    await expect(
      loadSupportQueueOverview('event-1', new Date()),
    ).rejects.toThrow('invalid count');
  });
});
