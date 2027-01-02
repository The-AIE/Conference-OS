/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Temporary EventSponsor rollout reads. Missing profile columns must fall
 * back to the legacy id/slug route instead of throwing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uniqueSponsorPaths } from '@/lib/sponsor-public-path';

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
  it('reports the named columns absent and backs off before probing again', async () => {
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
  it('uses a unique publicSlug only after the legacy id and name slug miss', async () => {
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

describe('profile rollout preserves existing generated links', () => {
  const OTHER_ID = 'csponsorrollout0000000002';

  function setupVisibleRows(companyName: string, collidingSegment: string) {
    const a = detail();
    const b = detail({
      id: OTHER_ID,
      sponsor: { ...detail().sponsor, companyName },
    });
    mocks.queryRaw.mockImplementation(async (strings: TemplateStringsArray) =>
      strings.join('').includes('information_schema')
        ? EVENT_SPONSOR_PROFILE_COLUMNS.map((column_name) => ({ column_name }))
        : [{ id: OTHER_ID }],
    );
    mocks.eventSponsorFindUnique.mockImplementation(async ({ where }) =>
      where.id === ES_ID ? a : where.id === OTHER_ID ? b : null,
    );
    mocks.eventSponsorFindMany.mockResolvedValue([a, b]);
    const url = uniqueSponsorPaths(
      EVENT.slug,
      [a, b].map((row) => ({
        id: String(row.id),
        companyName: String(
          (row.sponsor as { companyName: string }).companyName,
        ),
      })),
    ).get(ES_ID);
    expect(url?.split('/').at(-1)).toBe(collidingSegment);
  }

  it('does not let a visible profile slug override an existing unique generated name path', async () => {
    setupVisibleRows('Southwind', 'northwind');
    const row = await resolvePublicEventSponsor(EVENT.slug, 'northwind');
    expect(row?.id).toBe(ES_ID);
  });

  it('does not let a visible profile slug override the generated stable id fallback', async () => {
    setupVisibleRows('Northwind', ES_ID);
    const row = await resolvePublicEventSponsor(EVENT.slug, ES_ID);
    expect(row?.id).toBe(ES_ID);
  });

  it('rechecks a successful negative catalog probe after a schema change, without restarting', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-02T00:00:00Z'));
    mocks.queryRaw.mockResolvedValueOnce([{ column_name: 'publicSlug' }]);
    await expect(eventSponsorProfileColumnsReady()).resolves.toBe(false);

    mocks.queryRaw
      .mockResolvedValueOnce(
        EVENT_SPONSOR_PROFILE_COLUMNS.map((column_name) => ({ column_name })),
      )
      .mockResolvedValueOnce([{ id: ES_ID }]);
    await vi.advanceTimersByTimeAsync(EVENT_SPONSOR_PROFILE_PROBE_RETRY_MS);
    mocks.eventSponsorFindMany.mockResolvedValue([detail()]);
    const row = await resolvePublicEventSponsor(EVENT.slug, 'northwind-labs');
    expect(row?.id).toBe(ES_ID);
  });
});

describe('public sponsor query projection', () => {
  const publicSponsorSelect = {
    companyName: true,
    website: true,
    logoUrl: true,
    description: true,
    linkedinUrl: true,
    xHandle: true,
  };

  function expectPublicProjection(query: Record<string, unknown>, legacy: boolean) {
    expect(query).not.toHaveProperty('include');
    expect(query).toHaveProperty('select.sponsor', { select: publicSponsorSelect });
    for (const field of [
      'profileDraft', 'profileStatus', 'profileVersion', 'publicSlug',
      'compTickets', 'invoiceReference', 'invoiceSentDate',
    ]) {
      expect(query).not.toHaveProperty(`select.${field}`);
    }
    if (legacy) {
      expect(query).not.toHaveProperty('select.publishCodeOnPartnerPage');
    } else {
      expect(query).toHaveProperty('select.publishCodeOnPartnerPage', true);
    }
  }

  it('uses only the public sponsor projection for both detail attempts', async () => {
    mocks.eventSponsorFindUnique
      .mockRejectedValueOnce({ code: 'P2022' })
      .mockResolvedValueOnce(detail());

    await expect(resolvePublicEventSponsor(EVENT.slug, ES_ID)).resolves.toMatchObject({ id: ES_ID });
    expect(mocks.eventSponsorFindUnique).toHaveBeenCalledTimes(2);
    expectPublicProjection(mocks.eventSponsorFindUnique.mock.calls[0]![0], false);
    expectPublicProjection(mocks.eventSponsorFindUnique.mock.calls[1]![0], true);
  });

  it('uses only the public sponsor projection for both list attempts', async () => {
    mocks.eventSponsorFindMany
      .mockRejectedValueOnce({ code: 'P2022' })
      .mockResolvedValueOnce([detail()]);

    await expect(resolvePublicEventSponsor(EVENT.slug, 'northwind')).resolves.toMatchObject({ id: ES_ID });
    expect(mocks.eventSponsorFindMany).toHaveBeenCalledTimes(2);
    expectPublicProjection(mocks.eventSponsorFindMany.mock.calls[0]![0], false);
    expectPublicProjection(mocks.eventSponsorFindMany.mock.calls[1]![0], true);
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
