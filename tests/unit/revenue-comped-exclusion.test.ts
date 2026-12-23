/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sponsorCompFindMany: vi.fn(),
  ticketTypeFindMany: vi.fn(),
  registrationGroupBy: vi.fn(),
  groupOrderGroupBy: vi.fn(),
  ticketOrderAggregate: vi.fn(),
  discountCodeFindMany: vi.fn(),
  registrationFindMany: vi.fn(),
  eventSponsorGroupBy: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  sponsorTierFindMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    sponsorCompTicket: { findMany: mocks.sponsorCompFindMany },
    ticketType: { findMany: mocks.ticketTypeFindMany },
    registration: {
      groupBy: mocks.registrationGroupBy,
      findMany: mocks.registrationFindMany,
    },
    groupOrder: { groupBy: mocks.groupOrderGroupBy },
    ticketOrder: { aggregate: mocks.ticketOrderAggregate },
    discountCode: { findMany: mocks.discountCodeFindMany },
    sponsorTier: { findMany: mocks.sponsorTierFindMany },
    eventSponsor: {
      groupBy: mocks.eventSponsorGroupBy,
      findMany: mocks.eventSponsorFindMany,
    },
  },
}));

import revenueSummary from '@/lib/reports/definitions/revenue-summary.runner';
import revenueRealization from '@/lib/reports/definitions/revenue-realization.runner';

const PAID = {
  id: 'tt-paid',
  name: 'General admission',
  price: 15000,
  quantity: 100,
  isScholarship: false,
  isComped: false,
};
const MEDIA = {
  id: 'tt-media',
  name: 'Media credential',
  price: 0,
  quantity: 25,
  isScholarship: false,
  isComped: true,
};

const ctx = {
  eventId: 'event_1',
  timezone: 'UTC',
  filters: {},
};

describe('revenue reports exclude isComped media ticket types (#792)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sponsorCompFindMany.mockResolvedValue([]);
    mocks.ticketTypeFindMany.mockResolvedValue([PAID, MEDIA]);
    mocks.groupOrderGroupBy.mockResolvedValue([]);
    mocks.ticketOrderAggregate.mockResolvedValue({
      _sum: { amountCents: 0 },
      _count: { _all: 0 },
    });
    mocks.discountCodeFindMany.mockResolvedValue([]);
    mocks.registrationFindMany.mockResolvedValue([]);
    mocks.sponsorTierFindMany.mockResolvedValue([]);
    mocks.eventSponsorGroupBy.mockResolvedValue([]);
    mocks.eventSponsorFindMany.mockResolvedValue([]);
  });

  it('keeps the isComped Comp filter in the revenue-summary runner source', () => {
    const source = readFileSync(
      path.join(
        process.cwd(),
        'src/lib/reports/definitions/revenue-summary.runner.ts'
      ),
      'utf8'
    );
    expect(source).toContain('ticketType: { isComped: true }');
    expect(source).toContain('isComped: true');
  });

  it('revenue-summary does not collect cash for a media-comped registration', async () => {
    mocks.registrationGroupBy
      .mockResolvedValueOnce([
        { ticketTypeId: PAID.id, _count: { _all: 1 } },
        { ticketTypeId: MEDIA.id, _count: { _all: 1 } },
      ])
      .mockResolvedValueOnce([
        {
          ticketTypeId: PAID.id,
          _sum: { paidAmountCents: 15000 },
          _count: { _all: 1 },
        },
      ])
      .mockResolvedValueOnce([
        { ticketTypeId: MEDIA.id, _count: { _all: 1 } },
      ]);

    const result = await revenueSummary(ctx);
    const grossMedia = result.rows.find((r) => r.__rowId === `gross:${MEDIA.id}`);
    const grossPaid = result.rows.find((r) => r.__rowId === `gross:${PAID.id}`);
    const compMedia = result.rows.find((r) => r.__rowId === `comp:${MEDIA.id}`);
    const net = result.rows.find((r) => r.__rowId === 'net');

    expect(grossMedia).toMatchObject({
      collected: '$0',
      faceValue: '$0',
      count: 1,
    });
    expect(grossPaid).toMatchObject({
      collected: '$150',
      count: 1,
    });
    expect(compMedia).toMatchObject({
      section: 'Comp',
      collected: '$0',
      count: 1,
      detail: 'Comped ticket type',
    });
    expect(net?.collected).toBe('$150');
  });

  it('revenue-realization commits $0 for a $0 isComped media ticket type', async () => {
    mocks.registrationGroupBy
      .mockResolvedValueOnce([
        { ticketTypeId: PAID.id, _count: { _all: 1 } },
        { ticketTypeId: MEDIA.id, _count: { _all: 1 } },
      ])
      .mockResolvedValueOnce([
        { ticketTypeId: PAID.id, _sum: { paidAmountCents: 15000 } },
      ]);

    const result = await revenueRealization(ctx);
    const mediaRow = result.rows.find((r) => r.__rowId === `ticket:${MEDIA.id}`);
    const paidRow = result.rows.find((r) => r.__rowId === `ticket:${PAID.id}`);

    expect(mediaRow).toMatchObject({
      committed: '$0',
      collected: '$0',
      potential: '$0',
      sold: 1,
    });
    expect(paidRow).toMatchObject({
      committed: '$150',
      collected: '$150',
      sold: 1,
    });
    expect(mocks.eventSponsorGroupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          eventId: 'event_1',
          sponsor: { NOT: { contactEmail: { endsWith: '@tombstone.invalid' } } },
        },
      }),
    );
  });

  it('surfaces isMediaCredential in the registrations list query and badge', () => {
    const data = readFileSync(
      path.join(process.cwd(), 'src/lib/ticketing-data.ts'),
      'utf8'
    );
    const ui = readFileSync(
      path.join(
        process.cwd(),
        'src/app/(admin)/organizer/events/[slug]/registrations/registrations-manager.tsx'
      ),
      'utf8'
    );
    expect(data).toContain('r."isMediaCredential"');
    expect(ui).toContain('isMediaCredential');
    expect(ui).toContain('Media');
  });
});
