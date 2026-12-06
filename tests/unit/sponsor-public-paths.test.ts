/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Public /sponsors links. The booth resolver tries a CUID-shaped segment as
 * an EventSponsor id before matching name slugs, so a link may use a name
 * slug only when the resolver can map it back to exactly that sponsor:
 * non-empty, unique, not CUID-shaped, and not another sponsor's id. The
 * resolver in turn refuses a slug shared by two public sponsors.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  eventSponsorFindUnique: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    eventSponsor: {
      findUnique: mocks.eventSponsorFindUnique,
      findMany: mocks.eventSponsorFindMany,
    },
  },
}));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));

import { uniqueSponsorPaths } from '../../src/lib/sponsor-public-path';
import SponsorsPage from '../../src/app/(public)/events/[eventSlug]/sponsors/page';
import SponsorDetailPage from '../../src/app/(public)/events/[eventSlug]/sponsors/[eventSponsorId]/page';
import { SponsorsSection } from '../../src/app/(public)/events/[eventSlug]/components/landing-sections/sponsors';
import type { EventLandingSectionsProps } from '../../src/app/(public)/events/[eventSlug]/components/landing-sections/_shared';

const VICTIM = 'cmx9p4vgk0005g2jsb4bc3upc';
const ROWS = [
  { id: VICTIM, companyName: 'Echo' },
  { id: 'cattacker00000000000000001', companyName: VICTIM },
  { id: 'es_shape', companyName: 'Cabcdefghijklmnopqrstuvwxyz' },
  { id: 'es_empty', companyName: '!!!' },
  { id: 'es_a1', companyName: 'Acme Inc.' },
  { id: 'es_a2', companyName: 'ACME inc' },
  { id: 'es_plain', companyName: 'Plain Org' },
];

function hrefs(html: string): string[] {
  return [...html.matchAll(/href="(\/events\/ata-2027\/sponsors\/[^"]+)"/g)].map((m) => m[1]);
}

describe('uniqueSponsorPaths under /sponsors', () => {
  it('falls back to the id for colliding, CUID-shaped, empty, and duplicate slugs', () => {
    const paths = uniqueSponsorPaths('ata-2027', ROWS);
    expect(Object.fromEntries(paths)).toEqual({
      [VICTIM]: '/events/ata-2027/sponsors/echo',
      cattacker00000000000000001: '/events/ata-2027/sponsors/cattacker00000000000000001',
      es_shape: '/events/ata-2027/sponsors/es_shape',
      es_empty: '/events/ata-2027/sponsors/es_empty',
      es_a1: '/events/ata-2027/sponsors/es_a1',
      es_a2: '/events/ata-2027/sponsors/es_a2',
      es_plain: '/events/ata-2027/sponsors/plain-org',
    });
  });
});

function sponsorRow(id: string, companyName: string, tier = { id: 't_gold', name: 'Gold', kind: 'LEVEL', price: 500000, displayOrder: 1 }) {
  return {
    id,
    tierId: tier.id,
    paid: true,
    pipelineStage: null,
    logoUrl: null,
    sponsor: { companyName, logoUrl: null, description: null, website: null },
    tier,
    virtualBooth: null,
  };
}

describe('sponsors index page links', () => {
  beforeEach(() => vi.clearAllMocks());

  it('never links a name slug the booth page would resolve to another sponsor', async () => {
    const unpaidDuplicate = { ...sponsorRow('es_hidden', 'Plain Org'), paid: false, pipelineStage: 'PROSPECT' };
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event_1',
      name: 'All Things AI 2027',
      sponsors: [...ROWS.map((row) => sponsorRow(row.id, row.companyName)), unpaidDuplicate],
    });
    const html = renderToStaticMarkup(
      (await SponsorsPage({ params: Promise.resolve({ eventSlug: 'ata-2027' }) })) as ReactElement
    );
    const links = hrefs(html);
    expect(links).toContain('/events/ata-2027/sponsors/echo');
    expect(links).toContain('/events/ata-2027/sponsors/cattacker00000000000000001');
    expect(links).toContain('/events/ata-2027/sponsors/es_empty');
    // Shared with a non-public sponsor of the same event: the id, to be safe.
    expect(links).toContain('/events/ata-2027/sponsors/es_plain');
    expect(links.filter((href) => href.endsWith(`/${VICTIM}`))).toEqual([]);
  });
});

describe('landing sponsors section links', () => {
  it('dedupes slugs across sponsors and community partners', () => {
    const props = {
      eventSlug: 'ata-2027',
      sponsorsByTier: [
        { id: 'es_gold', logoUrl: null, sponsor: { companyName: 'Echo', logoUrl: null } },
        { id: 'cattacker00000000000000001', logoUrl: null, sponsor: { companyName: VICTIM, logoUrl: null } },
        { id: 'es_solo', logoUrl: null, sponsor: { companyName: 'Solo', logoUrl: null } },
      ],
      communityPartners: [{ id: 'es_partner', companyName: 'ECHO', logoUrl: null, website: null }],
    } as unknown as EventLandingSectionsProps;
    const links = hrefs(renderToStaticMarkup(SponsorsSection(props) as ReactElement));
    expect(links).toEqual([
      '/events/ata-2027/sponsors/es_gold',
      '/events/ata-2027/sponsors/cattacker00000000000000001',
      '/events/ata-2027/sponsors/solo',
    ]);
  });
});

describe('booth page resolver', () => {
  beforeEach(() => vi.clearAllMocks());

  it('refuses a name slug shared by two public sponsors instead of picking one', async () => {
    const event = { name: 'All Things AI 2027', slug: 'ata-2027', seedBatch: null, demoMode: false, status: 'PUBLISHED', endDate: new Date('2099-01-01'), externalTicketUrl: null };
    mocks.eventFindUnique.mockResolvedValue({ id: 'event_1' });
    mocks.eventSponsorFindMany.mockResolvedValue(
      ['es_a1', 'es_a2'].map((id) => ({
        ...sponsorRow(id, 'Acme'),
        eventId: 'event_1',
        customBenefits: null,
        publishCodeOnPartnerPage: false,
        boothNumber: null,
        ctaUrl: null,
        ctaTitle: null,
        ctaDescription: null,
        ctaLabel: null,
        event,
        sponsor: { companyName: 'Acme', website: null, logoUrl: null, description: null, linkedinUrl: null, xHandle: null },
      }))
    );
    await expect(
      SponsorDetailPage({ params: Promise.resolve({ eventSlug: 'ata-2027', eventSponsorId: 'acme' }) })
    ).rejects.toThrow('NOT_FOUND');
  });
});
