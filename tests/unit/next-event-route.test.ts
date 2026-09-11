/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * /api/public/next-event backs the site-wide countdown bar. It now carries
 * the event's call to action (tickets, else the owner's pre-sale CTA) and
 * still exposes only public fields.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getEventTypeCapabilities } from '@/lib/event-type';

const { findFirst } = vi.hoisted(() => ({ findFirst: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findFirst } } }));

import { GET } from '@/app/api/public/next-event/route';

function row(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Helios Summit 2027',
    slug: 'helios-2027',
    startDate: new Date('2027-05-01T12:00:00.000Z'),
    endDate: new Date('2027-05-02T22:00:00.000Z'),
    status: 'PUBLISHED',
    eventType: 'CONFERENCE',
    ticketSaleOpen: false,
    externalTicketUrl: null,
    pageConfig: null,
    ...overrides,
  };
}

async function payload(): Promise<Record<string, unknown> | null> {
  const response = await GET();
  return (await response.json()) as Record<string, unknown> | null;
}

describe('GET /api/public/next-event', () => {
  beforeEach(() => {
    findFirst.mockReset();
  });

  it('returns null when nothing is upcoming', async () => {
    findFirst.mockResolvedValue(null);
    expect(await payload()).toBeNull();
  });

  it("carries the owner's pre-sale CTA while tickets are closed, and nothing internal", async () => {
    findFirst.mockResolvedValue(
      row({
        pageConfig: {
          heroCtaLabel: 'Get the announcements',
          heroCtaHref: '/events/helios-2027/save-the-date',
        },
      }),
    );
    const body = await payload();

    expect(Object.keys(body ?? {}).sort()).toEqual(['cta', 'name', 'slug', 'startDate']);
    expect(body?.cta).toEqual({
      label: 'Get the announcements',
      href: '/events/helios-2027/save-the-date',
      external: false,
    });
  });

  it('switches to tickets when the public ticket CTA resolves', async () => {
    findFirst.mockResolvedValue(
      row({
        ticketSaleOpen: true,
        pageConfig: {
          heroCtaLabel: 'Get the announcements',
          heroCtaHref: '/events/helios-2027/save-the-date',
        },
      }),
    );
    const native = await payload();
    expect(native?.cta).toEqual({
      label: getEventTypeCapabilities('CONFERENCE').registerCtaLabel,
      href: '/events/helios-2027/register',
      external: false,
    });

    findFirst.mockResolvedValue(
      row({ ticketSaleOpen: true, externalTicketUrl: 'https://tickets.example.test/helios' }),
    );
    const external = await payload();
    expect(external?.cta).toMatchObject({
      href: 'https://tickets.example.test/helios',
      external: true,
    });
  });

  it('returns no CTA when tickets are closed and none is configured', async () => {
    findFirst.mockResolvedValue(row());
    expect((await payload())?.cta).toBeNull();
  });
});
