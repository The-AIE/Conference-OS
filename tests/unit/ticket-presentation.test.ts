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

    const presentation = await loadEventTicketPresentation(event(), 'example-conf', now);

    expect(presentation.ticketCta).toEqual({
      kind: 'native',
      href: '/events/example-conf/register',
      external: false,
    });
    expect(presentation.registrationClosed).toBe(false);
    expect((await presentation.loadCapacityAvailability())).toEqual({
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

    const presentation = await loadEventTicketPresentation(event({ ticketSaleOpen }), 'example-conf', new Date(EVENT_END.getTime() - 1));

    expect(presentation.ticketCta.kind).toBe(ctaKind);
    expect((await presentation.loadCapacityAvailability())).toEqual({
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

    const presentation = await loadEventTicketPresentation(event(), 'example-conf', new Date(EVENT_END.getTime() - 1));

    expect((await presentation.loadCapacityAvailability())).toEqual({
      state: 'sold-out',
      capacity: 1,
      message: 'Sold out',
      remaining: 0,
      showScarcity: false,
    });
    expect(mocks.count).toHaveBeenCalledTimes(1);
  });

  it('does not claim registration is open while native ticket sales are paused', async () => {
    mocks.count.mockResolvedValue(0);

    const presentation = await loadEventTicketPresentation({
      ...event({ ticketSaleOpen: false }), totalCapacity: 100, _count: { registrations: 0 },
    }, 'example-conf', new Date(EVENT_END.getTime() - 1));

    expect(presentation.ticketCta.kind).toBe('hidden');
    expect(presentation.registrationClosed).toBe(false);
    expect(await presentation.loadCapacityAvailability()).not.toMatchObject({
      state: 'open',
      message: 'Registration open',
    });
  });
});

it.each([
  ["recording-only", {}, false, 0], ["external", { externalTicketUrl: "https://tickets.example.org/options" }, true, 0],
  ["uncapped", { totalCapacity: null }, true, 0], ["closed", { status: "COMPLETED" as const }, true, 0],
  ["capped", {}, true, 1], ["paused", { ticketSaleOpen: false }, true, 1],
])("counts occupancy only when used: %s", async (_branch, overrides, useCapacity, expected) => {
  mocks.count.mockReset().mockResolvedValue(1);
  const presentation = await loadEventTicketPresentation({ ...event(), ...overrides }, "example-conf", new Date(EVENT_END.getTime() - 1));
  expect(mocks.count).not.toHaveBeenCalled();
  if (useCapacity) await Promise.all([presentation.loadCapacityAvailability(), presentation.loadCapacityAvailability()]);
  expect(mocks.count).toHaveBeenCalledTimes(expected);
  if (expected) expect(await presentation.loadHasPurchasableTicketTypes()).toBe(false);
  expect(mocks.count).toHaveBeenCalledTimes(expected);
});
