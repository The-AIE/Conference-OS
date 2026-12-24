/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Public partner page Register button. A partner's code reaches public HTML
 * only when the organizer opted that partner in, the code would be accepted
 * now, and the event is not a demo; a page that carries it is noindex.
 * Closed events and externally ticketed events get no Register button.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';

const mocks = vi.hoisted(() => ({
  eventSponsorFindUnique: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  eventFindUnique: vi.fn(),
  discountCodeFindFirst: vi.fn(),
  registrationCount: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    eventSponsor: {
      findUnique: mocks.eventSponsorFindUnique,
      findMany: mocks.eventSponsorFindMany,
    },
    event: { findUnique: mocks.eventFindUnique },
    discountCode: { findFirst: mocks.discountCodeFindFirst },
    registration: { count: mocks.registrationCount },
  },
}));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));

import SponsorDetailPage, {
  generateMetadata,
} from '../../src/app/(public)/events/[eventSlug]/sponsors/[eventSponsorId]/page';
import PartnerPage, {
  generateMetadata as partnerMetadata,
} from '../../src/app/(public)/events/[eventSlug]/partners/[eventSponsorId]/page';

const ES_ID = 'cpartnerpagetest000000001';
const COMMUNITY_TIER = { name: 'Community Partner', kind: 'LEVEL', price: 0 };
const NOW = new Date();
const inDays = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

type Overrides = {
  tier?: typeof COMMUNITY_TIER;
  publish?: boolean;
  paid?: boolean;
  pipelineStage?: string | null;
  event?: Record<string, unknown>;
};

function row(overrides: Overrides = {}) {
  return {
    id: ES_ID,
    eventId: 'event_1',
    paid: overrides.paid ?? true,
    pipelineStage: overrides.pipelineStage ?? null,
    customBenefits: {
      partnerDiscountCodeId: 'dc_1',
      ...((overrides.publish ?? true) ? { publishedPartnerDiscountCodeId: 'dc_1' } : {}),
    },
    publishCodeOnPartnerPage: overrides.publish ?? true,
    logoUrl: null,
    boothNumber: null,
    ctaUrl: null,
    ctaTitle: null,
    ctaDescription: null,
    ctaLabel: null,
    event: {
      name: 'All Things AI 2027',
      slug: 'ata-2027',
      seedBatch: null,
      demoMode: false,
      status: 'PUBLISHED',
      endDate: inDays(30),
      externalTicketUrl: null,
      ...overrides.event,
    },
    sponsor: {
      companyName: 'Echo',
      website: null,
      logoUrl: null,
      description: null,
      linkedinUrl: null,
      xHandle: null,
    },
    tier: overrides.tier ?? COMMUNITY_TIER,
    virtualBooth: null,
  };
}

const liveCode = {
  code: 'ECHO25',
  discountPercent: 25,
  discountAmount: null,
  maxUses: null,
  expiresAt: null,
};

const params = (segment = ES_ID) =>
  Promise.resolve({ eventSlug: 'ata-2027', eventSponsorId: segment });

async function renderPage(page = SponsorDetailPage, segment = ES_ID): Promise<string> {
  return renderToStaticMarkup((await page({ params: params(segment) })) as ReactElement);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.eventSponsorFindUnique.mockResolvedValue(row());
  mocks.eventSponsorFindMany.mockResolvedValue([]);
  mocks.eventFindUnique.mockImplementation(async (args: { where: { id?: string } }) =>
    args.where.id
      ? { timezone: 'UTC', ticketSaleOpen: true }
      : { id: 'event_1' }
  );
  mocks.discountCodeFindFirst.mockResolvedValue(liveCode);
  mocks.registrationCount.mockResolvedValue(0);
});

describe('partner page Register button', () => {
  it('carries the live code when the partner is opted in, and asks not to be indexed', async () => {
    const html = await renderPage();
    expect(html).toContain('href="/events/ata-2027/register?code=ECHO25"');
    expect(html).toContain('Register with 25% off');
    expect(html).toContain('← All partners');
    const meta = await generateMetadata({ params: params() });
    expect(meta.robots).toEqual({ index: false, follow: false });
  });

  it('404s at /partners for a paid non-partner sponsor tier', async () => {
    mocks.eventSponsorFindUnique.mockResolvedValue(
      row({ tier: { name: 'Gold', kind: 'LEVEL', price: 500000 } })
    );
    await expect(renderPage(PartnerPage)).rejects.toThrow('NOT_FOUND');
    expect(await partnerMetadata({ params: params() })).toEqual({
      title: 'Partner Not Found',
    });
  });
  it('serves the same page and metadata at /partners', async () => {
    expect(await renderPage(PartnerPage)).toContain('register?code=ECHO25');
  });

  it('is a plain Register link and never reads the code when the partner is not opted in', async () => {
    mocks.eventSponsorFindUnique.mockResolvedValue(row({ publish: false }));
    const html = await renderPage();
    expect(html).toContain('href="/events/ata-2027/register"');
    expect(html).not.toContain('ECHO25');
    expect(html).not.toContain('?code=');
    expect(mocks.discountCodeFindFirst).not.toHaveBeenCalled();
    const meta = await generateMetadata({ params: params() });
    expect(meta).not.toHaveProperty('robots');
  });

  it('never publishes a code on a demo event', async () => {
    mocks.eventSponsorFindUnique.mockResolvedValue(row({ event: { demoMode: true } }));
    const html = await renderPage();
    expect(html).toContain('href="/events/ata-2027/register"');
    expect(html).not.toContain('ECHO25');
    expect(mocks.discountCodeFindFirst).not.toHaveBeenCalled();
  });

  it.each([
    ['expired', { ...liveCode, expiresAt: inDays(-1) }, {}],
    ['used up', { ...liveCode, maxUses: 2 }, { uses: 2 }],
    ['before ticket sales open', liveCode, { salesOpen: false }],
  ] as const)('drops a %s code from the link', async (_label, code, opts) => {
    mocks.discountCodeFindFirst.mockResolvedValue(code);
    mocks.registrationCount.mockResolvedValue('uses' in opts ? opts.uses : 0);
    if ('salesOpen' in opts) {
      mocks.eventFindUnique.mockImplementation(async (args: { where: { id?: string } }) =>
        args.where.id ? { timezone: 'UTC', ticketSaleOpen: false } : { id: 'event_1' }
      );
    }
    const html = await renderPage();
    expect(html).toContain('href="/events/ata-2027/register"');
    expect(html).not.toContain('ECHO25');
    expect((await generateMetadata({ params: params() })).robots).toBeUndefined();
  });

  it('has no Register button and no code for a paid sponsor', async () => {
    mocks.eventSponsorFindUnique.mockResolvedValue(
      row({ tier: { name: 'Gold', kind: 'LEVEL', price: 500000 } })
    );
    const html = await renderPage();
    expect(html).not.toContain('/register');
    expect(html).toContain('← All sponsors');
    expect(mocks.discountCodeFindFirst).not.toHaveBeenCalled();
  });

  it.each([
    ['completed', { status: 'COMPLETED' }],
    ['past its end date', { endDate: inDays(-1) }],
    ['ticketed elsewhere', { externalTicketUrl: 'https://tickets.example.com/ata' }],
  ])('has no Register button when the event is %s', async (_label, event) => {
    mocks.eventSponsorFindUnique.mockResolvedValue(row({ event }));
    const html = await renderPage();
    expect(html).not.toContain('/register');
    expect(html).not.toContain('ECHO25');
    expect(html).toContain('← All partners');
    expect(mocks.discountCodeFindFirst).not.toHaveBeenCalled();
  });

  it('404s for an unpaid PROSPECT partner, by id or by name', async () => {
    const prospect = row({ paid: false, pipelineStage: 'PROSPECT' });
    mocks.eventSponsorFindUnique.mockResolvedValue(prospect);
    mocks.eventSponsorFindMany.mockResolvedValue([prospect]);
    await expect(renderPage()).rejects.toThrow('NOT_FOUND');
    await expect(renderPage(SponsorDetailPage, 'echo')).rejects.toThrow('NOT_FOUND');
    expect(mocks.discountCodeFindFirst).not.toHaveBeenCalled();
  });

  it('looks the code up only within the partner\'s own event', async () => {
    await renderPage();
    expect(mocks.discountCodeFindFirst.mock.calls[0][0].where).toEqual({
      id: 'dc_1',
      eventId: 'event_1',
    });
  });
});
