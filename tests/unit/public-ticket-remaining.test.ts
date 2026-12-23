/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  organizationFindFirst: vi.fn(),
  getTicketInventoryCounts: vi.fn(),
  revalidateTag: vi.fn(),
  cachedReads: [] as string[][],
  cacheKeyParts: null as null | string[],
  cacheOptions: null as null | {
    revalidate?: number;
    tags?: string[];
  },
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    organization: { findFirst: mocks.organizationFindFirst },
  },
}));

vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', () => ({
  getTicketInventoryCounts: mocks.getTicketInventoryCounts,
}));

vi.mock('next/cache', () => ({
  unstable_cache: (
    fn: (...args: string[]) => unknown,
    keyParts: string[],
    options: { revalidate?: number; tags?: string[] },
  ) => {
    mocks.cacheOptions = options;
    mocks.cacheKeyParts = keyParts;
    return (...args: string[]) => {
      mocks.cachedReads.push([...args]);
      return fn(...args);
    };
  },
  revalidateTag: mocks.revalidateTag,
}));

import {
  PUBLIC_TICKET_REMAINING_CACHE_SECONDS,
  PUBLIC_TICKET_REMAINING_CACHE_TAG,
  getPublicTicketRemainingCounts,
  invalidatePublicTicketRemainingCounts,
  loadPublicTicketRemainingCounts,
} from '@/lib/public-ticket-remaining';

type TicketFixture = {
  id: string;
  quantity: number;
  publishRemainingCount: boolean;
  isComped: boolean;
  isScholarship: boolean;
  saleStartsAt: Date | null;
  saleEndsAt: Date | null;
  tierGroup: string | null;
  tierOrder: number | null;
  tierProgressionRule: 'SOLD_OUT' | 'SOLD_OUT_OR_EXPIRED' | null;
};

const NOW = new Date('2026-09-06T20:00:00.000Z');

function ticket(overrides: Partial<TicketFixture> = {}): TicketFixture {
  return {
    id: 'general',
    quantity: 10,
    publishRemainingCount: true,
    isComped: false,
    isScholarship: false,
    saleStartsAt: null,
    saleEndsAt: null,
    tierGroup: null,
    tierOrder: null,
    tierProgressionRule: null,
    ...overrides,
  };
}

function organization(
  overrides: Record<string, unknown> = {},
  ticketTypes: TicketFixture[] = [ticket()],
) {
  return {
    id: 'org-1',
    featuredEvent: {
      id: 'event-1',
      status: 'PUBLISHED',
      visibility: 'PUBLIC',
      demoMode: false,
      ticketSaleOpen: true,
      accessPasswordHash: null,
      externalTicketUrl: null,
      endDate: new Date('2026-09-08T20:00:00.000Z'),
      ticketTypes,
      ...overrides,
    },
  };
}

function warningDump(args: unknown[]): string {
  const parts: string[] = [];
  const walk = (value: unknown, depth: number) => {
    if (depth > 6 || value == null) return;
    if (typeof value === 'string' || typeof value === 'number') {
      parts.push(String(value));
      return;
    }
    if (value instanceof Error) {
      parts.push(value.name, value.message, value.stack ?? '');
      walk(value.cause, depth + 1);
      if ('errors' in value && Array.isArray((value as AggregateError).errors)) {
        for (const nested of (value as AggregateError).errors) {
          walk(nested, depth + 1);
        }
      }
      for (const nested of Object.values(value)) walk(nested, depth + 1);
      return;
    }
    if (typeof value === 'object') {
      const rec = value as Record<string, unknown>;
      if (typeof rec.message === 'string') parts.push(rec.message);
      if (typeof rec.stack === 'string') parts.push(rec.stack);
      if ('cause' in rec) walk(rec.cause, depth + 1);
      for (const nested of Object.values(rec)) walk(nested, depth + 1);
    }
  };
  for (const arg of args) walk(arg, 0);
  return parts.join('\n');
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cachedReads.length = 0;
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  mocks.organizationFindFirst.mockResolvedValue(organization());
  mocks.getTicketInventoryCounts.mockResolvedValue(
    new Map([
      [
        'general',
        { sold: 6, held: 2, occupied: 8, remaining: 2 },
      ],
    ]),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe('public ticket remaining counter (#1832)', () => {
  it('uses one tagged 60-second public cache and immediate write invalidation', async () => {
    expect(PUBLIC_TICKET_REMAINING_CACHE_SECONDS).toBe(60);
    expect(mocks.cacheKeyParts).toEqual(['public-ticket-remaining-counts-v1']);
    expect(mocks.cacheOptions).toEqual({
      revalidate: 60,
      tags: [PUBLIC_TICKET_REMAINING_CACHE_TAG],
    });

    invalidatePublicTicketRemainingCounts();
    expect(mocks.revalidateTag).toHaveBeenCalledWith(
      PUBLIC_TICKET_REMAINING_CACHE_TAG,
      { expire: 0 },
    );

    await expect(
      getPublicTicketRemainingCounts({
        organizationId: 'org-1',
        eventId: 'event-1',
      }),
    ).resolves.toEqual([{ ticketTypeId: 'general', remaining: 2 }]);
    expect(mocks.cachedReads).toEqual([['org-1', 'event-1']]);

    await loadPublicTicketRemainingCounts({
      organizationId: 'org-1',
      eventId: 'event-1',
    });
    expect(mocks.cachedReads).toEqual([['org-1', 'event-1']]);
  });

  it('binds the query to both organization and featured event with a minimal select', async () => {
    await loadPublicTicketRemainingCounts(
      { organizationId: 'org-1', eventId: 'event-1' },
      NOW,
    );

    expect(mocks.organizationFindFirst).toHaveBeenCalledWith({
      where: { id: 'org-1', featuredEventId: 'event-1' },
      select: {
        id: true,
        featuredEvent: {
          where: publicEventListingWhere(),
          select: {
            id: true,
            status: true,
            visibility: true,
            demoMode: true,
            ticketSaleOpen: true,
            accessPasswordHash: true,
            externalTicketUrl: true,
            endDate: true,
            ticketTypes: {
              where: {
                quantity: { gt: 0 },
                isComped: false,
                isScholarship: false,
              },
              select: {
                id: true,
                quantity: true,
                publishRemainingCount: true,
                isComped: true,
                isScholarship: true,
                saleStartsAt: true,
                saleEndsAt: true,
                tierGroup: true,
                tierOrder: true,
                tierProgressionRule: true,
              },
            },
          },
        },
      },
    });
    const call = mocks.organizationFindFirst.mock.calls[0]?.[0];
    const ticketSelect = call.select.featuredEvent.select.ticketTypes.select;
    expect(ticketSelect).not.toHaveProperty('name');
    expect(ticketSelect).not.toHaveProperty('price');
    expect(ticketSelect).not.toHaveProperty('sold');
    expect(
      call.select.featuredEvent.select.ticketTypes.where,
    ).not.toHaveProperty('publishRemainingCount');
  });

  it('uses occupied registrations plus active holds and clamps hostile inventory at zero', async () => {
    const rows = [
      ticket({ id: 'available' }),
      ticket({ id: 'overbooked', quantity: 1 }),
      ticket({ id: 'additive' }),
      ticket({ id: 'nonfinite' }),
    ];
    mocks.organizationFindFirst.mockResolvedValue(organization({}, rows));
    mocks.getTicketInventoryCounts.mockResolvedValue(
      new Map([
        ['available', { sold: 4, held: -3, occupied: 1, remaining: 9 }],
        ['overbooked', { sold: 3, held: 2, occupied: 5, remaining: -4 }],
        ['additive', { sold: 4, held: 3, occupied: 7, remaining: 3 }],
        [
          'nonfinite',
          {
            sold: Number.POSITIVE_INFINITY,
            held: 2.9,
            occupied: 0,
            remaining: 10,
          },
        ],
      ]),
    );

    await expect(
      loadPublicTicketRemainingCounts(
        { organizationId: 'org-1', eventId: 'event-1' },
        NOW,
      ),
    ).resolves.toEqual([
      { ticketTypeId: 'available', remaining: 6 },
      { ticketTypeId: 'additive', remaining: 3 },
      { ticketTypeId: 'nonfinite', remaining: 8 },
    ]);

    expect(mocks.getTicketInventoryCounts).toHaveBeenCalledWith(
      rows,
      { eventId: 'event-1' },
      NOW,
    );
  });

  it('fails closed against hostile rows that bypass the database filter', async () => {
    const rows = [
      ticket({ id: 'visible' }),
      ticket({ id: 'opt-out', publishRemainingCount: false }),
      ticket({ id: 'comped', isComped: true }),
      ticket({ id: 'scholarship', isScholarship: true }),
      ticket({
        id: 'future',
        saleStartsAt: new Date('2026-09-07T20:00:00.000Z'),
      }),
      ticket({ id: 'sold-out', quantity: 1 }),
    ];
    mocks.organizationFindFirst.mockResolvedValue(organization({}, rows));
    mocks.getTicketInventoryCounts.mockResolvedValue(
      new Map(
        rows.map((row) => [
          row.id,
          row.id === 'sold-out'
            ? { sold: 1, held: 0, occupied: 1, remaining: 0 }
            : { sold: 1, held: 0, occupied: 1, remaining: 9 },
        ]),
      ),
    );

    await expect(
      loadPublicTicketRemainingCounts(
        { organizationId: 'org-1', eventId: 'event-1' },
        NOW,
      ),
    ).resolves.toEqual([{ ticketTypeId: 'visible', remaining: 9 }]);
  });

  it('loads opt-out ladder siblings but returns only the active opted-in tier', async () => {
    const rows = [
      ticket({
        id: 'early',
        quantity: 2,
        publishRemainingCount: false,
        tierGroup: 'general',
        tierOrder: 1,
        tierProgressionRule: 'SOLD_OUT',
      }),
      ticket({
        id: 'general',
        quantity: 10,
        tierGroup: 'general',
        tierOrder: 2,
        tierProgressionRule: 'SOLD_OUT',
      }),
    ];
    mocks.organizationFindFirst.mockResolvedValue(organization({}, rows));
    mocks.getTicketInventoryCounts.mockResolvedValue(
      new Map([
        ['early', { sold: 2, held: 0, occupied: 2, remaining: 0 }],
        ['general', { sold: 1, held: 1, occupied: 2, remaining: 8 }],
      ]),
    );

    await expect(
      loadPublicTicketRemainingCounts(
        { organizationId: 'org-1', eventId: 'event-1' },
        NOW,
      ),
    ).resolves.toEqual([{ ticketTypeId: 'general', remaining: 8 }]);

    const ticketWhere =
      mocks.organizationFindFirst.mock.calls[0]?.[0].select.featuredEvent.select
        .ticketTypes.where;
    expect(ticketWhere).toEqual({
      quantity: { gt: 0 },
      isComped: false,
      isScholarship: false,
    });
    expect(ticketWhere).not.toHaveProperty('publishRemainingCount');
  });

  it('hides an opted-in later tier while its opted-out predecessor still has capacity', async () => {
    const rows = [
      ticket({
        id: 'early',
        quantity: 2,
        publishRemainingCount: false,
        tierGroup: 'general',
        tierOrder: 1,
        tierProgressionRule: 'SOLD_OUT',
      }),
      ticket({
        id: 'general',
        quantity: 10,
        tierGroup: 'general',
        tierOrder: 2,
        tierProgressionRule: 'SOLD_OUT',
      }),
    ];
    mocks.organizationFindFirst.mockImplementation(
      async (query: {
        select?: {
          featuredEvent?: {
            select?: { ticketTypes?: { where?: Record<string, unknown> } };
          };
        };
      }) => {
        const org = organization({}, rows);
        const where = query.select?.featuredEvent?.select?.ticketTypes?.where;
        const filtered = where
          ? rows.filter((row) => {
              if (
                where.publishRemainingCount !== undefined &&
                row.publishRemainingCount !== where.publishRemainingCount
              ) {
                return false;
              }
              if (where.isComped !== undefined && row.isComped !== where.isComped) {
                return false;
              }
              if (
                where.isScholarship !== undefined &&
                row.isScholarship !== where.isScholarship
              ) {
                return false;
              }
              return true;
            })
          : rows;
        return {
          ...org,
          featuredEvent: {
            ...org.featuredEvent,
            ticketTypes: filtered,
          },
        };
      },
    );
    mocks.getTicketInventoryCounts.mockResolvedValue(
      new Map([
        ['early', { sold: 0, held: 0, occupied: 0, remaining: 2 }],
        ['general', { sold: 1, held: 1, occupied: 2, remaining: 8 }],
      ]),
    );

    await expect(
      loadPublicTicketRemainingCounts(
        { organizationId: 'org-1', eventId: 'event-1' },
        NOW,
      ),
    ).resolves.toEqual([]);
  });

  it('does not return another organization featured-event inventory', async () => {
    mocks.organizationFindFirst.mockImplementation(
      async ({
        where,
      }: {
        where: { id?: string; featuredEventId?: string };
      }) => {
        if (where.id === 'org-b' && where.featuredEventId === 'event-b') {
          return organization({ id: 'event-b' }, [
            ticket({ id: 'org-b-general' }),
          ]);
        }
        if (where.id === 'org-a' && where.featuredEventId === 'event-a') {
          return organization({ id: 'event-a' }, [
            ticket({ id: 'org-a-general' }),
          ]);
        }
        return null;
      },
    );
    mocks.getTicketInventoryCounts.mockResolvedValue(
      new Map([
        ['org-b-general', { sold: 0, held: 0, occupied: 0, remaining: 10 }],
        ['org-a-general', { sold: 0, held: 0, occupied: 0, remaining: 10 }],
      ]),
    );

    await expect(
      loadPublicTicketRemainingCounts(
        { organizationId: 'org-a', eventId: 'event-b' },
        NOW,
      ),
    ).resolves.toEqual([]);
    await expect(
      loadPublicTicketRemainingCounts(
        { organizationId: 'org-b', eventId: 'event-b' },
        NOW,
      ),
    ).resolves.toEqual([{ ticketTypeId: 'org-b-general', remaining: 10 }]);
  });

  it.each([
    ['draft', { status: 'DRAFT' }],
    ['private', { visibility: 'PRIVATE' }],
    ['demo shop window', { demoMode: true }],
    ['closed sales', { ticketSaleOpen: false }],
    ['password gated', { accessPasswordHash: 'scrypt:private' }],
    ['external ticketing', { externalTicketUrl: 'https://tickets.example' }],
    ['past event', { endDate: new Date('2026-09-05T20:00:00.000Z') }],
  ])('returns no rows for a %s event', async (_label, eventOverrides) => {
    mocks.organizationFindFirst.mockResolvedValue(
      organization(eventOverrides),
    );

    await expect(
      loadPublicTicketRemainingCounts(
        { organizationId: 'org-1', eventId: 'event-1' },
        NOW,
      ),
    ).resolves.toEqual([]);
    expect(mocks.getTicketInventoryCounts).not.toHaveBeenCalled();
  });

  it('does not query when either scope identifier is absent', async () => {
    await expect(
      loadPublicTicketRemainingCounts(
        { organizationId: '', eventId: 'event-1' },
        NOW,
      ),
    ).resolves.toEqual([]);
    await expect(
      loadPublicTicketRemainingCounts(
        { organizationId: 'org-1', eventId: '' },
        NOW,
      ),
    ).resolves.toEqual([]);
    expect(mocks.organizationFindFirst).not.toHaveBeenCalled();
  });

  it.each(['P2021', 'P2022'])(
    'degrades schema error %s to no rows with a sanitized warning',
    async (code) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      mocks.organizationFindFirst.mockRejectedValue(
        Object.assign(new Error('private database detail'), { code }),
      );

      await expect(
        loadPublicTicketRemainingCounts(
          { organizationId: 'org-1', eventId: 'event-1' },
          NOW,
        ),
      ).resolves.toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]).toHaveLength(1);
      const dumped = warningDump(warn.mock.calls.flat());
      expect(dumped).toContain(code);
      expect(dumped).not.toContain('private database detail');
      warn.mockRestore();
    },
  );

  it('does not hide an unexpected database failure', async () => {
    mocks.organizationFindFirst.mockRejectedValue(
      new Error('unexpected query failure'),
    );
    await expect(
      loadPublicTicketRemainingCounts(
        { organizationId: 'org-1', eventId: 'event-1' },
        NOW,
      ),
    ).rejects.toThrow('unexpected query failure');
  });
});
