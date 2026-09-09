/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  organizationFindFirst: vi.fn(),
  getTicketInventoryCounts: vi.fn(),
  revalidateTag: vi.fn(),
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
    _keyParts: string[],
    options: { revalidate?: number; tags?: string[] },
  ) => {
    mocks.cacheOptions = options;
    return fn;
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

beforeEach(() => {
  vi.clearAllMocks();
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
          select: expect.objectContaining({
            id: true,
            status: true,
            visibility: true,
            demoMode: true,
            ticketSaleOpen: true,
            accessPasswordHash: true,
            externalTicketUrl: true,
            endDate: true,
          }),
        },
      },
    });
    const call = mocks.organizationFindFirst.mock.calls[0]?.[0];
    const ticketSelect = call.select.featuredEvent.select.ticketTypes.select;
    expect(ticketSelect).not.toHaveProperty('name');
    expect(ticketSelect).not.toHaveProperty('price');
    expect(ticketSelect).not.toHaveProperty('sold');
  });

  it('uses occupied registrations plus active holds and clamps hostile inventory at zero', async () => {
    const rows = [
      ticket({ id: 'available' }),
      ticket({ id: 'overbooked', quantity: 1 }),
    ];
    mocks.organizationFindFirst.mockResolvedValue(organization({}, rows));
    mocks.getTicketInventoryCounts.mockResolvedValue(
      new Map([
        ['available', { sold: 4, held: 3, occupied: 7, remaining: 3 }],
        ['overbooked', { sold: 3, held: 2, occupied: 5, remaining: -4 }],
      ]),
    );

    await expect(
      loadPublicTicketRemainingCounts(
        { organizationId: 'org-1', eventId: 'event-1' },
        NOW,
      ),
    ).resolves.toEqual([{ ticketTypeId: 'available', remaining: 3 }]);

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
      expect(String(warn.mock.calls[0]?.[0])).toContain(code);
      expect(String(warn.mock.calls[0]?.[0])).not.toContain(
        'private database detail',
      );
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
