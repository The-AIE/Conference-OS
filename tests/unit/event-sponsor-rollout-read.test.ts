/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Temporary EventSponsor rollout reads. Missing profile columns must fall
 * back to the legacy id/slug route instead of throwing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  eventFindUnique: vi.fn(),
  eventSponsorFindUnique: vi.fn(),
  eventSponsorFindMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    event: { findUnique: mocks.eventFindUnique },
    eventSponsor: {
      findUnique: mocks.eventSponsorFindUnique,
      findMany: mocks.eventSponsorFindMany,
    },
  },
}));

import {
  EVENT_SPONSOR_PROFILE_COLUMNS,
  EVENT_SPONSOR_PROFILE_PROBE_RETRY_MS,
  eventSponsorProfileColumnsReady,
  isMissingColumnError,
  isSchemaDriftError,
  readEventSponsorOrLegacy,
  resetEventSponsorProfileColumnCache,
  resolvePublicEventSponsor,
} from '@/lib/event-sponsor-rollout-read';

const ES_ID = 'csponsorrollout0000000001';
const EVENT = {
  name: 'Summit 2027',
  slug: 'summit-2027',
  seedBatch: null,
  demoMode: false,
  status: 'PUBLISHED',
  endDate: new Date('2099-01-01'),
  externalTicketUrl: null,
};

function detail(overrides: Record<string, unknown> = {}) {
  return {
    id: ES_ID,
    eventId: 'event_1',
    paid: true,
    pipelineStage: null,
    logoUrl: null,
    boothNumber: null,
    customBenefits: null,
    publishCodeOnPartnerPage: false,
    ctaTitle: null,
    ctaDescription: null,
    ctaUrl: null,
    ctaLabel: null,
    event: EVENT,
    sponsor: {
      companyName: 'Northwind',
      website: null,
      logoUrl: null,
      description: 'A public sponsor',
      linkedinUrl: null,
      xHandle: null,
    },
    tier: { name: 'Gold', kind: 'LEVEL', price: 1 },
    virtualBooth: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetEventSponsorProfileColumnCache();
  mocks.queryRaw.mockResolvedValue([]);
  mocks.eventFindUnique.mockResolvedValue({ id: 'event_1' });
  mocks.eventSponsorFindUnique.mockResolvedValue(detail());
  mocks.eventSponsorFindMany.mockResolvedValue([detail()]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('missing-column classification', () => {
  it('treats Prisma P2022 and PostgreSQL 42703 as missing columns', () => {
    expect(isMissingColumnError({ code: 'P2022' })).toBe(true);
    expect(isMissingColumnError({ code: 'P2010', meta: { code: '42703' } })).toBe(
      true,
    );
    expect(isMissingColumnError({ code: 'P2021' })).toBe(false);
    expect(isSchemaDriftError({ code: '42P01' })).toBe(true);
  });
});

describe('cached profile-column probe', () => {
  it('reports the named columns absent and caches the information_schema check', async () => {
    mocks.queryRaw.mockResolvedValue([{ column_name: 'publicSlug' }]);

    await expect(eventSponsorProfileColumnsReady()).resolves.toBe(false);
    await expect(eventSponsorProfileColumnsReady()).resolves.toBe(false);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(1);
    expect(EVENT_SPONSOR_PROFILE_COLUMNS).toEqual([
      'publicSlug',
      'profileDraft',
      'profileStatus',
      'profileVersion',
    ]);
  });

  it('reports ready only when every named profile column is present', async () => {
    mocks.queryRaw.mockResolvedValue(
      EVENT_SPONSOR_PROFILE_COLUMNS.map((column_name) => ({ column_name })),
    );
    await expect(eventSponsorProfileColumnsReady()).resolves.toBe(true);
  });

  it('treats a failed probe as missing columns', async () => {
    mocks.queryRaw.mockRejectedValue({ code: 'P2022' });
    await expect(eventSponsorProfileColumnsReady()).resolves.toBe(false);
  });

  it('retries a failed probe after backoff instead of caching the outage', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-02T00:00:00Z'));
    mocks.queryRaw.mockRejectedValueOnce({ code: 'P1001' });

    await expect(eventSponsorProfileColumnsReady()).resolves.toBe(false);
    await expect(eventSponsorProfileColumnsReady()).resolves.toBe(false);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(1);

    mocks.queryRaw.mockResolvedValue(
      EVENT_SPONSOR_PROFILE_COLUMNS.map((column_name) => ({ column_name })),
    );
    await vi.advanceTimersByTimeAsync(EVENT_SPONSOR_PROFILE_PROBE_RETRY_MS);
    await expect(eventSponsorProfileColumnsReady()).resolves.toBe(true);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(2);
  });
});

describe('legacy public sponsor route', () => {
  it('resolves a CUID through the legacy id path when profile columns are absent', async () => {
    const row = await resolvePublicEventSponsor('summit-2027', ES_ID);
    expect(row?.id).toBe(ES_ID);
    expect(row?.sponsor.companyName).toBe('Northwind');
    expect(mocks.eventSponsorFindUnique).toHaveBeenCalled();
    expect(mocks.queryRaw).toHaveBeenCalledTimes(1);
  });

  it('resolves a unique company-name slug when profile columns are absent', async () => {
    mocks.eventSponsorFindUnique.mockResolvedValue(null);
    const row = await resolvePublicEventSponsor('summit-2027', 'northwind');
    expect(row?.id).toBe(ES_ID);
    expect(mocks.eventSponsorFindMany).toHaveBeenCalled();
  });

  it('retries a P2022 detail read with the legacy select and still returns the sponsor', async () => {
    mocks.eventSponsorFindUnique
      .mockRejectedValueOnce({ code: 'P2022' })
      .mockResolvedValueOnce({
        ...detail(),
        publishCodeOnPartnerPage: undefined,
      });

    const row = await resolvePublicEventSponsor('summit-2027', ES_ID);
    expect(row?.id).toBe(ES_ID);
    expect(row?.publishCodeOnPartnerPage).toBe(false);
    expect(mocks.eventSponsorFindUnique).toHaveBeenCalledTimes(2);
  });

  it('does not throw when a list read misses a column', async () => {
    mocks.eventSponsorFindUnique.mockResolvedValue(null);
    mocks.eventSponsorFindMany
      .mockRejectedValueOnce({ code: 'P2022' })
      .mockResolvedValueOnce([
        { ...detail(), publishCodeOnPartnerPage: undefined },
      ]);

    await expect(
      resolvePublicEventSponsor('summit-2027', 'northwind'),
    ).resolves.toMatchObject({ id: ES_ID, publishCodeOnPartnerPage: false });
  });
});

describe('publicSlug route when profile columns exist', () => {
  it('prefers a unique publicSlug before the legacy id or name slug', async () => {
    mocks.queryRaw
      .mockResolvedValueOnce(
        EVENT_SPONSOR_PROFILE_COLUMNS.map((column_name) => ({ column_name })),
      )
      .mockResolvedValueOnce([{ id: ES_ID }]);

    const row = await resolvePublicEventSponsor('summit-2027', 'northwind-labs');
    expect(row?.id).toBe(ES_ID);
    expect(mocks.eventSponsorFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: ES_ID } }),
    );
  });
});

describe('readEventSponsorOrLegacy', () => {
  it('returns the legacy result after P2022 and rethrows other errors', async () => {
    await expect(
      readEventSponsorOrLegacy(
        async () => {
          throw { code: 'P2022' };
        },
        async () => 'legacy',
      ),
    ).resolves.toBe('legacy');

    await expect(
      readEventSponsorOrLegacy(
        async () => {
          throw { code: 'P1001' };
        },
        async () => 'legacy',
      ),
    ).rejects.toMatchObject({ code: 'P1001' });
  });
});
