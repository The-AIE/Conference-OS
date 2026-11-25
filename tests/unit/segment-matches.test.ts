/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clampSegmentMatchPage,
  normalizeSegmentMatchPage,
  SEGMENT_MATCH_PAGE_SIZE,
  segmentMatchPageCount,
  segmentMatchSkip,
  buildSegmentRegistrationWhere,
} from '@/lib/segments';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireAdminOrDemoEvent: vi.fn(),
  requireEventPermission: vi.fn(),
  eventFindUnique: vi.fn(),
  registrationCount: vi.fn(),
  registrationFindMany: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
  requireAdminOrDemoEvent: mocks.requireAdminOrDemoEvent,
}));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    registration: {
      count: mocks.registrationCount,
      findMany: mocks.registrationFindMany,
    },
  },
}));

vi.mock('@/lib/demo-mode-guard', () => {
  class DemoModeMutationError extends Error {
    constructor(message = 'Mutations are not permitted in Demo Mode.') {
      super(message);
      this.name = 'DemoModeMutationError';
    }
  }
  return {
    DemoModeMutationError,
    assertNotDemoEvent: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

import {
  previewSegmentCountAction,
  querySegmentMatchesAction,
} from '../../src/app/(admin)/organizer/events/[slug]/segments/actions';

const definition = {
  op: 'and' as const,
  conditions: [{ field: 'status' as const, op: 'eq' as const, value: 'CONFIRMED' }],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_1');
  mocks.requireAdminOrDemoEvent.mockResolvedValue({
    mode: 'admin',
    readOnly: false,
  });
  mocks.eventFindUnique.mockResolvedValue({
    id: 'event_1',
    slug: 'acme-2027',
  });
  mocks.registrationCount.mockResolvedValue(0);
  mocks.registrationFindMany.mockResolvedValue([]);
});

describe('segment match pagination helpers', () => {
  it('normalizes invalid pages to 1 and floors fractions', () => {
    expect(normalizeSegmentMatchPage(undefined)).toBe(1);
    expect(normalizeSegmentMatchPage(0)).toBe(1);
    expect(normalizeSegmentMatchPage(-3)).toBe(1);
    expect(normalizeSegmentMatchPage('nope')).toBe(1);
    expect(normalizeSegmentMatchPage(2.9)).toBe(2);
    expect(normalizeSegmentMatchPage('4')).toBe(4);
  });

  it('computes page counts and clamps within range', () => {
    expect(segmentMatchPageCount(0)).toBe(0);
    expect(segmentMatchPageCount(SEGMENT_MATCH_PAGE_SIZE)).toBe(1);
    expect(segmentMatchPageCount(SEGMENT_MATCH_PAGE_SIZE + 1)).toBe(2);
    expect(clampSegmentMatchPage(99, 0)).toBe(1);
    expect(clampSegmentMatchPage(99, 30)).toBe(2);
    expect(clampSegmentMatchPage(1, 30)).toBe(1);
  });

  it('derives skip offsets for server-side windows', () => {
    expect(segmentMatchSkip(1)).toBe(0);
    expect(segmentMatchSkip(2)).toBe(SEGMENT_MATCH_PAGE_SIZE);
    expect(segmentMatchSkip(3, 10)).toBe(20);
  });
});

describe('querySegmentMatchesAction (filter → list + event isolation)', () => {
  it('requires admin and rejects slug/eventId mismatch (no leak)', async () => {
    const result = await querySegmentMatchesAction(
      'acme-2027',
      'event_other',
      definition,
      1
    );
    expect(result).toEqual({ success: false, error: 'Event not found' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'acme-2027',
    });
    expect(mocks.requireAdmin).toHaveBeenCalledOnce();
    expect(mocks.registrationCount).not.toHaveBeenCalled();
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
  });

  it('rejects when requireAdmin throws', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('Unauthorized'));
    const result = await querySegmentMatchesAction(
      'acme-2027',
      'event_1',
      definition,
      1
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Unauthorized/);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'acme-2027',
    });
    expect(mocks.registrationCount).not.toHaveBeenCalled();
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
  });

  it('rejects invalid filter definitions fail-closed', async () => {
    const result = await querySegmentMatchesAction(
      'acme-2027',
      'event_1',
      { field: 'status', op: 'eq', value: 'CONFIRMED' },
      1
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/and|or|group/i);
    expect(mocks.registrationCount).not.toHaveBeenCalled();
  });

  it('returns empty page without findMany when count is zero', async () => {
    mocks.registrationCount.mockResolvedValueOnce(0);
    const result = await querySegmentMatchesAction(
      'acme-2027',
      'event_1',
      definition,
      1
    );
    expect(result.success).toBe(true);
    expect(result.count).toBe(0);
    expect(result.page).toBe(1);
    expect(result.totalPages).toBe(0);
    expect(result.rows).toEqual([]);
    expect(result.pageSize).toBe(SEGMENT_MATCH_PAGE_SIZE);
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();

    const expectedWhere = buildSegmentRegistrationWhere('event_1', definition);
    expect(mocks.registrationCount).toHaveBeenCalledWith({
      where: expectedWhere,
    });
  });

  it('scopes count/findMany to the event via buildSegmentRegistrationWhere', async () => {
    const now = new Date('2026-07-01T12:00:00.000Z');
    mocks.registrationCount.mockResolvedValueOnce(2);
    mocks.registrationFindMany.mockResolvedValueOnce([
      {
        id: 'reg_1',
        email: 'a@example.com',
        firstName: 'Ada',
        lastName: 'Lovelace',
        organization: 'Analytical Engines',
        jobTitle: 'Mathematician',
        status: 'CONFIRMED',
        ticketTypeId: 'tt_1',
        checkInAt: null,
        createdAt: now,
        ticketType: { name: 'General' },
      },
      {
        id: 'reg_2',
        email: 'b@example.com',
        firstName: 'Grace',
        lastName: 'Hopper',
        organization: null,
        jobTitle: null,
        status: 'CHECKED_IN',
        ticketTypeId: 'tt_2',
        checkInAt: now,
        createdAt: now,
        ticketType: { name: 'VIP' },
      },
    ]);

    const result = await querySegmentMatchesAction(
      'acme-2027',
      'event_1',
      definition,
      1
    );

    expect(result.success).toBe(true);
    expect(result.count).toBe(2);
    expect(result.page).toBe(1);
    expect(result.totalPages).toBe(1);
    expect(result.rows).toHaveLength(2);
    expect(result.rows?.[0]).toMatchObject({
      id: 'reg_1',
      email: 'a@example.com',
      firstName: 'Ada',
      ticketTypeName: 'General',
      checkInAt: null,
      createdAt: now.toISOString(),
    });
    expect(result.rows?.[1].checkInAt).toBe(now.toISOString());

    const expectedWhere = buildSegmentRegistrationWhere('event_1', definition);
    expect(expectedWhere).toEqual({
      AND: [{ eventId: 'event_1' }, { status: 'CONFIRMED' }],
    });
    expect(mocks.registrationCount).toHaveBeenCalledWith({
      where: expectedWhere,
    });
    expect(mocks.registrationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expectedWhere,
        skip: 0,
        take: SEGMENT_MATCH_PAGE_SIZE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      })
    );
  });

  it('clamps page and uses skip for page 2 (never client-full dump)', async () => {
    const total = SEGMENT_MATCH_PAGE_SIZE + 3;
    mocks.registrationCount.mockResolvedValueOnce(total);
    mocks.registrationFindMany.mockResolvedValueOnce([]);

    const result = await querySegmentMatchesAction(
      'acme-2027',
      'event_1',
      definition,
      99
    );

    expect(result.success).toBe(true);
    expect(result.count).toBe(total);
    expect(result.page).toBe(2);
    expect(result.totalPages).toBe(2);
    expect(mocks.registrationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: SEGMENT_MATCH_PAGE_SIZE,
        take: SEGMENT_MATCH_PAGE_SIZE,
      })
    );
  });

  it('does not query a different event when slug resolves to event_1', async () => {
    mocks.registrationCount.mockResolvedValueOnce(1);
    mocks.registrationFindMany.mockResolvedValueOnce([
      {
        id: 'reg_x',
        email: 'x@example.com',
        firstName: 'X',
        lastName: 'Y',
        organization: null,
        jobTitle: null,
        status: 'CONFIRMED',
        ticketTypeId: null,
        checkInAt: null,
        createdAt: new Date(),
        ticketType: null,
      },
    ]);

    await querySegmentMatchesAction('acme-2027', 'event_1', definition, 1);

    const whereArg = mocks.registrationCount.mock.calls[0][0].where;
    // eventId must be present; foreign event ids must not appear as the scope.
    expect(JSON.stringify(whereArg)).toContain('event_1');
    expect(JSON.stringify(whereArg)).not.toContain('event_2');
  });
});

describe('previewSegmentCountAction still event-scoped', () => {
  it('counts with the same event-scoped where as the match list', async () => {
    mocks.registrationCount.mockResolvedValueOnce(7);
    const result = await previewSegmentCountAction(
      'acme-2027',
      'event_1',
      definition
    );
    expect(result).toEqual({ success: true, count: 7 });
    expect(mocks.registrationCount).toHaveBeenCalledWith({
      where: buildSegmentRegistrationWhere('event_1', definition),
    });
  });
});
