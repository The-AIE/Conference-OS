/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { queryRaw, findMany } = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  findMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    $queryRaw: queryRaw,
    supportCase: { findMany },
  },
}));

import {
  buildSupportCaseIdsQuery,
  loadSupportCaseList,
  SUPPORT_CASE_LIST_LIMIT,
} from '@/lib/support/case-list-query';
import { resolveSupportListState } from '@/lib/support/queue-query';

function sqlText(sql: { strings: readonly string[] }): string {
  return sql.strings.join('?').replace(/\s+/g, ' ').trim();
}

const now = new Date('2026-08-28T12:00:00.000Z');

describe('bounded support case list query (#1602)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('composes every existing filter with HIGH_OR_URGENT and breached SLA', () => {
    const state = resolveSupportListState({
      status: 'open',
      assignee: 'user-1',
      tag: 'VIP',
      snoozed: 'only',
      priority: 'HIGH_OR_URGENT',
      sla: 'breached',
      sort: 'createdAt',
      dir: 'asc',
    });
    const query = buildSupportCaseIdsQuery({
      eventId: 'event-1',
      queueId: 'queue-1',
      state,
      now,
    });
    const text = sqlText(query);

    expect(text).toContain('c."eventId" = ?');
    expect(text).toContain('q."eventId" = ?');
    expect(text).toContain('c."queueId" = ?');
    expect(text).toContain("c.status IN ('OPEN', 'PENDING')");
    expect(text).toContain('c."assigneeClerkId" = ?');
    expect(text).toContain('c.tags @> ARRAY[?]::text[]');
    expect(text).toContain('c."snoozedUntil" > ?');
    expect(text).toContain("c.priority IN ('HIGH', 'URGENT')");
    expect(text).toContain("c.status = 'OPEN'");
    expect(text).toContain('<= ?');
    expect(text).toContain('ORDER BY c."createdAt" ASC, c.id ASC');
    expect(text).toContain('LIMIT ?');
    expect(query.values).toContain('vip');
    expect(query.values).toContain(SUPPORT_CASE_LIST_LIMIT);
  });

  it('implements not_breached as the null-safe logical complement', () => {
    const state = resolveSupportListState({
      status: 'all',
      snoozed: 'all',
      sla: 'not_breached',
    });
    const text = sqlText(
      buildSupportCaseIdsQuery({ eventId: 'event-1', state, now }),
    );

    expect(text).toContain('NOT (');
    expect(text).toContain('COALESCE(q."slaMinutes", 0) > 0');
    expect(text).not.toContain("c.status IN ('OPEN', 'PENDING') AND");
  });

  it('defensively caps hydrated IDs, rechecks event scope, and preserves SQL order', async () => {
    const ids = Array.from({ length: 105 }, (_, index) => ({
      id: `case-${index}`,
    }));
    queryRaw.mockResolvedValue(ids);
    findMany.mockResolvedValue([
      {
        id: 'case-1',
        number: 2,
        subject: 'Second',
        status: 'OPEN',
        priority: 'HIGH',
        fromEmail: 'second@example.com',
        fromName: null,
        assigneeClerkId: null,
        firstResponseAt: null,
        updatedAt: now,
        createdAt: now,
        tags: [],
        snoozedUntil: null,
        queue: { id: 'queue-1', name: 'General', slug: 'general' },
        _count: { messages: 1 },
      },
      {
        id: 'case-0',
        number: 1,
        subject: 'First',
        status: 'OPEN',
        priority: 'URGENT',
        fromEmail: 'first@example.com',
        fromName: null,
        assigneeClerkId: null,
        firstResponseAt: null,
        updatedAt: now,
        createdAt: now,
        tags: [],
        snoozedUntil: null,
        queue: { id: 'queue-1', name: 'General', slug: 'general' },
        _count: { messages: 1 },
      },
    ]);

    const rows = await loadSupportCaseList({
      eventId: 'event-1',
      state: resolveSupportListState({}),
      now,
    });

    const findArgs = findMany.mock.calls[0][0];
    expect(findArgs.where.eventId).toBe('event-1');
    expect(findArgs.where.id.in).toHaveLength(SUPPORT_CASE_LIST_LIMIT);
    expect(findArgs.take).toBe(SUPPORT_CASE_LIST_LIMIT);
    expect(rows.map((row) => row.id)).toEqual(['case-0', 'case-1']);
  });
});
