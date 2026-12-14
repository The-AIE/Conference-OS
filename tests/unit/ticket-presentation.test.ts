/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  count: vi.fn(),
  occupyingInventoryWhere: vi.fn(() => ({ status: { not: 'CANCELLED' } })),
}));

vi.mock('@/lib/db', () => ({
  prisma: { registration: { count: mocks.count } },
}));

vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', () => ({
  getTicketInventoryCounts: vi.fn(),
  occupyingInventoryWhere: mocks.occupyingInventoryWhere,
}));

import { loadEventTicketPresentation } from '@/app/(public)/events/[eventSlug]/ticket-presentation';

// Deliberately in the wall-clock past: only the loader-supplied `now` can keep the boundary open.
const EVENT_END = new Date('2020-06-01T12:00:00.000Z');

function event(overrides: { ticketSaleOpen?: boolean } = {}) {
  return {
    id: 'event-1',
    ticketSaleOpen: true,
    externalTicketUrl: null,
    status: 'PUBLISHED' as const,
    endDate: EVENT_END,
    totalCapacity: 1,
    ticketTypes: [],
    _count: { registrations: 1 },
    ...overrides,
  };
}

describe('loadEventTicketPresentation', () => {
  beforeEach(() => {
    mocks.count.mockReset();
    mocks.occupyingInventoryWhere.mockClear();
  });

  it.each([
    ['immediately before', new Date(EVENT_END.getTime() - 1)],
    ['at', new Date(EVENT_END)],
  ])('uses one instant %s the event end for CTA, closed copy, and capacity', async (_label, now) => {
    mocks.count.mockResolvedValue(0);

    const presentation = await loadEventTicketPresentation(
      event(),
      'example-conf',
      now,
    );

    expect(presentation.ticketCta).toEqual({
      kind: 'native',
      href: '/events/example-conf/register',
      external: false,
    });
    expect(presentation.registrationClosed).toBe(false);
    expect(presentation.capacityAvailability).toEqual({
      state: 'limited',
      capacity: 1,
      remaining: 1,
      message: 'Only 1 spot left',
      showScarcity: true,
    });
    expect(mocks.occupyingInventoryWhere).toHaveBeenCalledWith(
      { eventId: 'event-1' },
      now,
    );
  });

  it.each([
    ['sales open', true, 'native'],
    ['sales paused', false, 'hidden'],
  ])('ignores a cancelled/non-occupying row for live native capacity when %s', async (_label, ticketSaleOpen, ctaKind) => {
    mocks.count.mockResolvedValue(0);

    const presentation = await loadEventTicketPresentation(
      event({ ticketSaleOpen }),
      'example-conf',
      new Date(EVENT_END.getTime() - 1),
    );

    expect(presentation.ticketCta.kind).toBe(ctaKind);
    expect(presentation.capacityAvailability).toEqual({
      state: 'limited',
      capacity: 1,
      remaining: 1,
      message: 'Only 1 spot left',
      showScarcity: true,
    });
    expect(mocks.count).toHaveBeenCalledTimes(1);
  });

  it('reports sold out when occupying inventory reaches capacity', async () => {
    mocks.count.mockResolvedValue(1);

    const presentation = await loadEventTicketPresentation(
      event(),
      'example-conf',
      new Date(EVENT_END.getTime() - 1),
    );

    expect(presentation.capacityAvailability).toEqual({
      state: 'sold-out',
      capacity: 1,
      message: 'Sold out',
      remaining: 0,
      showScarcity: false,
    });
    expect(mocks.count).toHaveBeenCalledTimes(1);
  });
});
