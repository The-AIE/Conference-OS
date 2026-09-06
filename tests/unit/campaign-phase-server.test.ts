/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: { event: { findUnique: mocks.findUnique } },
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: mocks.warn }),
}));

import { loadCampaignPhase } from '@/lib/campaign-phase-server';

const NOW = new Date('2026-09-15T12:00:00.000Z');

function eventRow() {
  return {
    slug: 'orbital-summit',
    status: 'PUBLISHED',
    endDate: new Date('2027-04-20T21:00:00.000Z'),
    ticketSaleOpen: true,
    externalTicketUrl: null,
    scheduleStatus: 'PUBLISHED',
    cfpOpen: true,
    ticketTypes: [{ quantity: 100, sold: 25 }],
    campaignPhases: [
      {
        key: 'tickets',
        label: 'Tickets available',
        startsAt: new Date('2026-09-01T00:00:00.000Z'),
        ctaText: 'Register',
        ctaHref: '/events/orbital-summit/register',
        altText: null,
        altHref: null,
        showKeys: ['HERO'],
        hideKeys: ['NEWS'],
      },
    ],
  };
}

describe('loadCampaignPhase', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reads one event and resolves an immutable serializable phase', async () => {
    mocks.findUnique.mockResolvedValue(eventRow());

    const result = await loadCampaignPhase({
      eventId: 'event-1',
      now: NOW,
    });

    expect(mocks.findUnique).toHaveBeenCalledWith({
      where: { id: 'event-1' },
      select: expect.objectContaining({
        slug: true,
        status: true,
        endDate: true,
        ticketSaleOpen: true,
        externalTicketUrl: true,
        scheduleStatus: true,
        cfpOpen: true,
        ticketTypes: expect.any(Object),
        campaignPhases: {
          where: { startsAt: { lte: NOW } },
          orderBy: [{ startsAt: 'desc' }, { key: 'asc' }],
          select: expect.any(Object),
        },
      }),
    });
    expect(result?.key).toBe('tickets');
    expect(result?.startsAt).toBe('2026-09-01T00:00:00.000Z');
    expect(Object.isFrozen(result)).toBe(true);
    expect(() => JSON.stringify(result)).not.toThrow();
  });

  it('forwards candidate-aware homepage anchor readiness', async () => {
    const row = eventRow();
    row.campaignPhases[0].ctaHref = '#future-renderer';
    row.campaignPhases[0].showKeys = ['future-renderer-row'];
    row.campaignPhases[0].hideKeys = ['legacy-row'];
    mocks.findUnique.mockResolvedValue(row);
    const isHomepageAnchorReady = vi.fn(() => true);

    const result = await loadCampaignPhase({
      eventId: 'event-1',
      now: NOW,
      isHomepageAnchorReady,
    });

    expect(result?.primaryCta.href).toBe('#future-renderer');
    expect(isHomepageAnchorReady).toHaveBeenCalledWith({
      href: '#future-renderer',
      phase: {
        key: 'tickets',
        showKeys: ['future-renderer-row'],
        hideKeys: ['legacy-row'],
      },
    });
  });

  it('returns null without a query when no featured eventId exists', async () => {
    await expect(
      loadCampaignPhase({
        eventId: null,
        now: NOW,
      }),
    ).resolves.toBeNull();
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });

  it('returns null when the event is missing', async () => {
    mocks.findUnique.mockResolvedValue(null);

    await expect(
      loadCampaignPhase({
        eventId: 'missing',
        now: NOW,
      }),
    ).resolves.toBeNull();
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it.each(['P2021', 'P2022', 'P1001']) (
    'degrades Prisma query failure %s to no resolved phase',
    async (code) => {
      mocks.findUnique.mockRejectedValue(
        Object.assign(new Error('sensitive database detail'), { code }),
      );

      await expect(
        loadCampaignPhase({
          eventId: 'event-1',
          now: NOW,
        }),
      ).resolves.toBeNull();
      expect(mocks.warn).toHaveBeenCalledWith(
        'campaign phase load failed; using no active phase',
        { code },
      );
    },
  );

  it('degrades an unclassified query failure without leaking its message', async () => {
    mocks.findUnique.mockRejectedValue(new Error('secret connection detail'));

    await expect(
      loadCampaignPhase({
        eventId: 'event-1',
        now: NOW,
      }),
    ).resolves.toBeNull();
    expect(mocks.warn).toHaveBeenCalledWith(
      'campaign phase load failed; using no active phase',
      { code: 'unknown' },
    );
  });
});
