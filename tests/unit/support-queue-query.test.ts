/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  normalizeSupportListQueryValue,
  parseSupportPriorityFilter,
  parseSupportSlaFilter,
  parseSupportSort,
  resolveSupportListState,
  supportListHref,
  supportCaseOrderBy,
  toggleSortHref,
} from '@/lib/support/queue-query';

// ── #924 saved-view filter shape helpers (page exports) ────────────────
// Stub page-only deps so named pure parsers can be imported without RSC.
vi.mock('next/link', () => ({ default: (props: object) => props }));
vi.mock('next/navigation', () => ({ notFound: vi.fn() }));
vi.mock('@/lib/auth', () => ({
  getCurrentSubject: vi.fn().mockResolvedValue(null),
  requireAdmin: vi.fn(),
  requireAdminOrDemoEvent: vi.fn(),
}));
vi.mock('@/lib/db', () => {
  const supportSavedView = {
    findMany: vi.fn(),
    create: vi.fn(),
    count: vi.fn(),
    deleteMany: vi.fn(),
  };
  // Serialize interactive txs so concurrent callers cannot both pass a count-then-create
  // (unit-harness stand-in for DB atomicity of prisma.$transaction).
  let txLock: Promise<void> = Promise.resolve();
  const prisma = {
    event: { findUnique: vi.fn() },
    supportSavedView,
    supportQueue: { findMany: vi.fn() },
    supportCase: {
      groupBy: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
    },
    eventMember: { findMany: vi.fn() },
    supportCaseViewer: { findMany: vi.fn() },
    $transaction: vi.fn(async (fn: (tx: typeof prisma) => Promise<unknown>) => {
      let release!: () => void;
      const prev = txLock;
      txLock = new Promise<void>((resolve) => {
        release = resolve;
      });
      await prev;
      try {
        return await fn(prisma);
      } finally {
        release();
      }
    }),
  };
  return { prisma };
});
vi.mock('@/lib/support/presence', () => ({ PRESENCE_STALE_MS: 60_000 }));
vi.mock('@/lib/support/csat', () => ({ loadCsatRollup: vi.fn() }));
vi.mock('@/lib/support/queues', () => ({
  ensureDefaultSupportQueues: vi.fn(),
}));
vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/support/support-nav',
  () => ({ default: () => null }),
);
vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/support/queue-toolbar',
  () => ({ default: () => null }),
);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import {
  parseSupportSavedViewFilters,
  parseSupportSavedViewSort,
  SUPPORT_SAVED_VIEW_FETCH_LIMIT,
} from '../../src/app/(admin)/organizer/events/[slug]/support/page';
import {
  deleteSupportViewAction,
  saveSupportViewAction,
} from '../../src/app/(admin)/organizer/events/[slug]/support/actions';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';

describe('support queue query (#891)', () => {
  it('defaults sort to updatedAt desc', () => {
    expect(parseSupportSort(null, null)).toEqual({
      field: 'updatedAt',
      dir: 'desc',
    });
  });

  it('accepts allowed sort fields only', () => {
    expect(parseSupportSort('subject', 'asc')).toEqual({
      field: 'subject',
      dir: 'asc',
    });
    expect(parseSupportSort('evil', 'asc').field).toBe('updatedAt');
  });

  it('builds prisma orderBy for allowed columns', () => {
    expect(supportCaseOrderBy('number', 'asc')).toEqual({ number: 'asc' });
    expect(supportCaseOrderBy('priority', 'desc')).toEqual({
      priority: 'desc',
    });
  });

  it('toggles sort direction in href', () => {
    const href = toggleSortHref({
      base: '/support',
      params: new URLSearchParams('status=open'),
      field: 'subject',
      currentField: 'subject',
      currentDir: 'asc',
    });
    expect(href).toContain('sort=subject');
    expect(href).toContain('dir=desc');
  });

  it('parses every priority and SLA filter with safe invalid fallbacks', () => {
    for (const value of [
      'all',
      'LOW',
      'NORMAL',
      'HIGH',
      'URGENT',
      'HIGH_OR_URGENT',
    ]) {
      expect(parseSupportPriorityFilter(value)).toBe(value);
    }
    for (const value of ['all', 'breached', 'not_breached']) {
      expect(parseSupportSlaFilter(value)).toBe(value);
    }
    expect(parseSupportPriorityFilter('high')).toBe('all');
    expect(parseSupportSlaFilter('late')).toBe('all');
  });

  it('hydrates a saved view, then applies URL overrides per key', () => {
    const state = resolveSupportListState(
      { priority: 'URGENT', dir: 'asc' },
      {
        queue: 'sponsors',
        status: 'open',
        assignee: 'unassigned',
        priority: 'HIGH',
        sla: 'breached',
      },
      { field: 'createdAt', dir: 'desc' },
    );

    expect(state).toEqual({
      queue: 'sponsors',
      status: 'open',
      assignee: 'unassigned',
      tag: '',
      snoozed: 'hide',
      priority: 'URGENT',
      sla: 'breached',
      sort: 'createdAt',
      dir: 'asc',
    });
  });

  it('uses the first value for repeated priority, SLA, sort, and direction keys', () => {
    const state = resolveSupportListState({
      priority: ['URGENT', 'LOW'],
      sla: ['breached', 'all'],
      sort: ['priority', 'subject'],
      dir: ['asc', 'desc'],
    });

    expect(state.priority).toBe('URGENT');
    expect(state.sla).toBe('breached');
    expect(state.sort).toBe('priority');
    expect(state.dir).toBe('asc');
    expect(normalizeSupportListQueryValue(['view-1', 'view-2'])).toBe(
      'view-1',
    );
    expect(normalizeSupportListQueryValue([])).toBeUndefined();
  });

  it('materializes hydrated filters in links without retaining a saved view id', () => {
    const state = resolveSupportListState(
      {},
      { queue: 'sponsors', priority: 'HIGH_OR_URGENT', sla: 'breached' },
      { field: 'priority', dir: 'desc' },
    );
    const href = supportListHref('ata', state, { queue: 'all' });
    const params = new URL(href, 'https://example.test').searchParams;

    expect(params.get('queue')).toBe('all');
    expect(params.get('priority')).toBe('HIGH_OR_URGENT');
    expect(params.get('sla')).toBe('breached');
    expect(params.get('sort')).toBe('priority');
    expect(params.has('view')).toBe(false);
  });
});

describe('support saved-view hardening (#924)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireAdmin).mockResolvedValue('owner_clerk_1');
    vi.mocked(prisma.event.findUnique).mockResolvedValue({
      id: 'event_1',
      slug: 'demo',
      name: 'Demo',
    } as never);
  });

  it('parses valid string filter fields and rejects malformed tag objects', () => {
    expect(
      parseSupportSavedViewFilters({
        queue: 'sponsors',
        status: 'open',
        tag: 'vip',
        priority: 'HIGH_OR_URGENT',
        sla: 'breached',
      }),
    ).toEqual({
      queue: 'sponsors',
      status: 'open',
      tag: 'vip',
      priority: 'HIGH_OR_URGENT',
      sla: 'breached',
    });

    // The crash path from the retro-review: { tag: {} } must not coerce to string.
    expect(parseSupportSavedViewFilters({ tag: {} })).toBeNull();
    expect(parseSupportSavedViewFilters({ queue: ['x'] })).toBeNull();
    expect(parseSupportSavedViewFilters('nope')).toBeNull();
    expect(parseSupportSavedViewFilters(null)).toEqual({});
  });

  it('parses sortJson only when field/dir are strings', () => {
    expect(parseSupportSavedViewSort({ field: 'subject', dir: 'asc' })).toEqual(
      { field: 'subject', dir: 'asc' },
    );
    expect(parseSupportSavedViewSort({ field: { evil: true } })).toBeNull();
    expect(parseSupportSavedViewSort([{ field: 'subject' }])).toBeNull();
    expect(parseSupportSavedViewSort(null)).toEqual({});
  });

  it('caps saved-view list fetch at 50', () => {
    expect(SUPPORT_SAVED_VIEW_FETCH_LIMIT).toBe(50);
  });

  it('rejects create when owner is at the per-event view cap', async () => {
    vi.mocked(prisma.supportSavedView.count).mockResolvedValue(25);
    const result = await saveSupportViewAction('demo', {
      name: 'My view',
      filtersJson: { queue: 'all' },
      sortJson: { field: 'updatedAt', dir: 'desc' },
    });
    expect(result).toEqual({
      success: false,
      error: 'Limit of 25 saved views per event reached',
    });
    expect(prisma.supportSavedView.create).not.toHaveBeenCalled();
  });

  it('rejects create when filtersJson exceeds ~10KB', async () => {
    vi.mocked(prisma.supportSavedView.count).mockResolvedValue(0);
    const huge = 'x'.repeat(11 * 1024);
    const result = await saveSupportViewAction('demo', {
      name: 'Huge',
      filtersJson: { tag: huge },
      sortJson: { field: 'updatedAt', dir: 'desc' },
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toMatch(/10KB size limit/i);
    }
    expect(prisma.supportSavedView.create).not.toHaveBeenCalled();
  });

  it('rejects create when filtersJson has non-string fields', async () => {
    vi.mocked(prisma.supportSavedView.count).mockResolvedValue(0);
    const result = await saveSupportViewAction('demo', {
      name: 'Bad shape',
      filtersJson: { tag: { nested: true } },
      sortJson: {},
    });
    expect(result).toEqual({
      success: false,
      error: 'Invalid filters shape',
    });
    expect(prisma.supportSavedView.create).not.toHaveBeenCalled();
  });

  it('creates a view when under caps with valid payload', async () => {
    vi.mocked(prisma.supportSavedView.count).mockResolvedValue(3);
    vi.mocked(prisma.supportSavedView.create).mockResolvedValue({
      id: 'view_1',
    } as never);
    const result = await saveSupportViewAction('demo', {
      name: 'VIP open',
      filtersJson: {
        status: 'open',
        tag: 'vip',
        priority: 'HIGH_OR_URGENT',
        sla: 'breached',
      },
      sortJson: { field: 'updatedAt', dir: 'desc' },
      shared: true,
    });
    expect(result).toEqual({
      success: true,
      id: 'view_1',
      message: 'Saved view “VIP open”',
    });
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.supportSavedView.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventId: 'event_1',
          ownerClerkId: 'owner_clerk_1',
          name: 'VIP open',
          filtersJson: expect.objectContaining({
            priority: 'HIGH_OR_URGENT',
            sla: 'breached',
          }),
          shared: true,
        }),
      }),
    );
  });

  it('enforces the per-owner cap under concurrent creates at the boundary', async () => {
    // Two simultaneous creates at count=24: only one may succeed (cap 25).
    let storeCount = 24;
    vi.mocked(prisma.supportSavedView.count).mockImplementation(
      (async () => storeCount) as never,
    );
    vi.mocked(prisma.supportSavedView.create).mockImplementation(
      (async () => {
        storeCount += 1;
        return { id: `view_${storeCount}` };
      }) as never,
    );

    const base = {
      filtersJson: { queue: 'all' },
      sortJson: { field: 'updatedAt', dir: 'desc' },
    };
    const [a, b] = await Promise.all([
      saveSupportViewAction('demo', { ...base, name: 'Concurrent A' }),
      saveSupportViewAction('demo', { ...base, name: 'Concurrent B' }),
    ]);

    const successes = [a, b].filter((r) => r.success);
    const failures = [a, b].filter((r) => !r.success);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    if (!failures[0]!.success) {
      expect(failures[0]!.error).toBe(
        'Limit of 25 saved views per event reached',
      );
    }
    expect(storeCount).toBe(25);
    expect(prisma.supportSavedView.create).toHaveBeenCalledTimes(1);
  });

  it('delete requires original owner — shared does not authorize delete', async () => {
    vi.mocked(prisma.supportSavedView.deleteMany).mockResolvedValue({
      count: 0,
    } as never);
    const denied = await deleteSupportViewAction('demo', 'shared_view_other');
    expect(denied.success).toBe(false);
    if (!denied.success) {
      expect(denied.error).toMatch(/not the owner/i);
    }
    expect(prisma.supportSavedView.deleteMany).toHaveBeenCalledWith({
      where: {
        id: 'shared_view_other',
        eventId: 'event_1',
        ownerClerkId: 'owner_clerk_1',
      },
    });
    // Must NOT include shared:true as an alternate delete path.
    const where = vi.mocked(prisma.supportSavedView.deleteMany).mock
      .calls[0]?.[0]?.where as Record<string, unknown>;
    expect(where).not.toHaveProperty('OR');
    expect(where).not.toHaveProperty('shared');
  });

  it('owner can delete their own view', async () => {
    vi.mocked(prisma.supportSavedView.deleteMany).mockResolvedValue({
      count: 1,
    } as never);
    const result = await deleteSupportViewAction('demo', 'my_view');
    expect(result).toEqual({ success: true });
    expect(prisma.supportSavedView.deleteMany).toHaveBeenCalledWith({
      where: {
        id: 'my_view',
        eventId: 'event_1',
        ownerClerkId: 'owner_clerk_1',
      },
    });
  });
});
