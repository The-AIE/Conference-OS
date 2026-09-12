/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1983 "Two bars, one family": the brand payload's parent-site and events-bar
 * fields, the derived Past events query, and the pure helpers behind both bars.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  organizationFindFirst: vi.fn(),
  eventFindUnique: vi.fn(),
  eventFindMany: vi.fn(),
  ticketTypeFindMany: vi.fn(),
  getSiteHeaderNav: vi.fn(),
  getSiteParentBarNav: vi.fn(),
  getEventHeaderNavOverride: vi.fn(),
  viewerHoldsEventTicket: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    organization: { findFirst: mocks.organizationFindFirst },
    event: { findUnique: mocks.eventFindUnique, findMany: mocks.eventFindMany },
    ticketType: { findMany: mocks.ticketTypeFindMany },
  },
}));
vi.mock('@/lib/nav-items-query', () => ({
  getSiteHeaderNav: mocks.getSiteHeaderNav,
  getSiteParentBarNav: mocks.getSiteParentBarNav,
  getEventHeaderNavOverride: mocks.getEventHeaderNavOverride,
}));
vi.mock('@/lib/workshop-access-server', () => ({
  viewerHoldsEventTicket: mocks.viewerHoldsEventTicket,
}));

import {
  getPublicBrand,
  getPublicFamilyNav,
  type PublicBrandPayload,
} from '../../src/lib/public-brand';
import {
  PAST_EVENTS_NAV_LIMIT,
  loadPastEventsNav,
  pastEventsNavWhere,
} from '../../src/lib/public-family-nav-query';
import { publicEventNav } from '../../src/lib/public-event-nav';
import {
  PAST_SPEAKERS_LINK,
  buildEventsBarEntries,
  familyParentEntries,
  featuredEventBarState,
  formatEventBarDates,
  isFamilyHref,
  readParentSiteUrl,
} from '../../src/lib/public-header-nav';
import { DEFAULT_VISUAL_TEMPLATE } from '../../src/lib/visual-templates';

const PARENT_NAV = [
  {
    label: 'Events',
    children: [
      { href: 'https://brand.example.org/events', label: 'Local Events', external: true },
    ],
  },
  { href: 'https://brand.example.org/newsletter', label: 'News', external: true },
];
const SITE_NAV = [
  { href: '/news', label: 'News' },
  { href: '/about', label: 'About' },
];
/** The featured event's bar for eventRow(): Eventbrite tickets, so an external Register CTA. */
const FEATURED_2027_BAR = {
  event: { slug: 'brand-2027', name: 'Brand 2027', dates: 'Apr 18–21', city: 'Raleigh' },
  eventNav: publicEventNav('brand-2027', {
    externalTicketUrl: 'https://www.eventbrite.com/brand-2027',
    showRegister: true,
    cfpOpen: false,
  }),
  cta: {
    href: 'https://www.eventbrite.com/brand-2027',
    external: true,
    label: 'Register',
    ariaLabel: 'Register for this event',
  },
};

function familyOrg(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Brand Events',
    markSvgUrl: null,
    logoUrl: '/brand/logo.svg',
    parentSiteUrl: 'https://brand.example.org',
    parentSiteName: 'Brand',
    featuredEventId: 'evt_2027',
    featuredEvent: { slug: 'brand-2027' },
    ...overrides,
  };
}

function eventRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'evt_2027',
    name: 'Brand 2027',
    logoUrl: '/events/brand-2027/logo.svg',
    slug: 'brand-2027',
    ticketSaleOpen: true,
    externalTicketUrl: 'https://www.eventbrite.com/brand-2027',
    status: 'PUBLISHED',
    startDate: new Date('2027-04-18T13:00:00Z'),
    endDate: new Date('2027-04-21T21:00:00Z'),
    timezone: 'America/New_York',
    venue: { city: 'Raleigh' },
    features: {},
    cfpOpen: false,
    ...overrides,
  };
}

/** The site-level brand select and the family select are told apart by their keys. */
function mockOrganization(family: Record<string, unknown> | null) {
  mocks.organizationFindFirst.mockImplementation(
    async (args: { select: Record<string, unknown> }) =>
      'parentSiteUrl' in args.select
        ? family
        : { name: 'Brand Events', markSvgUrl: null, logoUrl: '/brand/logo.svg' }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ticketTypeFindMany.mockResolvedValue([]);
  mocks.viewerHoldsEventTicket.mockResolvedValue(false);
  mocks.getSiteHeaderNav.mockResolvedValue(SITE_NAV);
  mocks.getSiteParentBarNav.mockResolvedValue(PARENT_NAV);
  mocks.getEventHeaderNavOverride.mockResolvedValue(null);
  mocks.eventFindMany.mockResolvedValue([{ slug: 'brand-2026', name: 'Brand 2026' }]);
  mocks.eventFindUnique.mockResolvedValue(eventRow());
});

describe('brand payload: parent site and events bar (#1983)', () => {
  it('site-level: parent fields, PARENT_BAR items, featured event identity, nav source and past events', async () => {
    mockOrganization(familyOrg());
    const brand = await getPublicBrand('', { includeFamilyNav: true });

    expect(brand?.family).toMatchObject({
      parentSiteUrl: 'https://brand.example.org',
      parentSiteName: 'Brand',
      parentLogoUrl: '/brand/logo.svg',
      parentNav: PARENT_NAV,
      routeEvent: null,
      pastEvents: [{ slug: 'brand-2026', name: 'Brand 2026' }],
    });
    expect(brand?.family?.featured).toEqual(FEATURED_2027_BAR);
    expect(mocks.eventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { slug: 'brand-2027' } })
    );
    // The featured event never appears under Past events.
    expect(mocks.eventFindMany.mock.calls[0][0].where.id).toEqual({ not: 'evt_2027' });
  });

  it('event page: the route event identity, plus the featured bar so soft navigation keeps it', async () => {
    mockOrganization(familyOrg());
    mocks.eventFindUnique.mockImplementation(async (args: { where: { slug: string } }) =>
      args.where.slug === 'brand-2026'
        ? eventRow({
            id: 'evt_2026',
            slug: 'brand-2026',
            name: 'Brand 2026',
            status: 'COMPLETED',
            externalTicketUrl: null,
            startDate: new Date('2026-04-27T13:00:00Z'),
            endDate: new Date('2026-04-28T21:00:00Z'),
            venue: { city: ' Raleigh ' },
          })
        : eventRow()
    );
    const brand = await getPublicBrand('brand-2026', { includeFamilyNav: true });

    expect(brand?.family?.routeEvent).toEqual({
      slug: 'brand-2026',
      name: 'Brand 2026',
      dates: 'Apr 27–28',
      city: 'Raleigh',
    });
    expect(brand?.family?.featured).toEqual(FEATURED_2027_BAR);
    expect(mocks.eventFindUnique).toHaveBeenCalledTimes(2);
    expect(mocks.eventFindMany.mock.calls[0][0].where.id).toEqual({ not: 'evt_2027' });
  });

  it("the featured event's own page reuses the route load for the featured bar", async () => {
    mockOrganization(familyOrg());
    const brand = await getPublicBrand('brand-2027', { includeFamilyNav: true });

    expect(brand?.family?.routeEvent).toEqual(FEATURED_2027_BAR.event);
    expect(brand?.family?.featured).toEqual(FEATURED_2027_BAR);
    expect(mocks.eventFindUnique).toHaveBeenCalledTimes(1);
    // Small and serializable: derived bar fields only, never a nested brand payload.
    expect(Object.keys(brand?.family?.featured ?? {})).toEqual(['event', 'eventNav', 'cta']);
    expect(JSON.parse(JSON.stringify(brand?.family))).toEqual(brand?.family);
  });

  it('getPublicFamilyNav: the family payload for an unknown event slug, nothing without a parent site', async () => {
    mockOrganization(familyOrg());
    const fam = await getPublicFamilyNav({ respectViewerRegistration: true });
    expect(fam).toMatchObject({ routeEvent: null, featured: FEATURED_2027_BAR });

    mockOrganization(familyOrg({ parentSiteUrl: null }));
    expect(await getPublicFamilyNav({ respectViewerRegistration: true })).toBeNull();
  });

  it('moves the site header links into the parent bar when there are no PARENT_BAR rows', async () => {
    mockOrganization(familyOrg({ parentSiteName: '  ' }));
    mocks.getSiteParentBarNav.mockResolvedValue(null);
    const brand = await getPublicBrand('', { includeFamilyNav: true });

    expect(brand?.family?.parentNav).toEqual(SITE_NAV);
    expect(brand?.family?.parentSiteName).toBe('Brand Events');
  });

  it('adds nothing for a tenant without a valid https parent site, or when the caller does not ask', async () => {
    for (const parentSiteUrl of [null, 'http://brand.example.org', '/about']) {
      mockOrganization(familyOrg({ parentSiteUrl }));
      const site = await getPublicBrand('', { includeFamilyNav: true });
      const event = await getPublicBrand('brand-2027', { includeFamilyNav: true });
      expect(site && 'family' in site).toBe(false);
      expect(event && 'family' in event).toBe(false);
    }

    vi.clearAllMocks();
    mockOrganization(familyOrg());
    mocks.getSiteHeaderNav.mockResolvedValue(SITE_NAV);
    mocks.eventFindUnique.mockResolvedValue(eventRow());
    const apiSite = await getPublicBrand('');
    const apiEvent = await getPublicBrand('brand-2027');
    expect(apiSite && 'family' in apiSite).toBe(false);
    expect(apiEvent && 'family' in apiEvent).toBe(false);
    expect(mocks.organizationFindFirst).toHaveBeenCalledTimes(1);
    expect(mocks.getSiteParentBarNav).not.toHaveBeenCalled();
    expect(mocks.eventFindMany).not.toHaveBeenCalled();
  });
});

describe('Past events menu query (#1983)', () => {
  const now = new Date('2026-09-12T12:00:00Z');

  it('uses the homepage visibility predicate, public statuses, conferences, ended events, and excludes the featured event', () => {
    expect(pastEventsNavWhere(now, 'evt_2027')).toEqual({
      status: { in: ['PUBLISHED', 'COMPLETED'] },
      eventType: 'CONFERENCE',
      endDate: { lt: now },
      OR: [{ visibility: null }, { visibility: 'PUBLIC' }],
      id: { not: 'evt_2027' },
    });
    expect(pastEventsNavWhere(now, null)).not.toHaveProperty('id');
  });

  it('is bounded to six and ordered newest first', async () => {
    await loadPastEventsNav('evt_2027', now);
    expect(PAST_EVENTS_NAV_LIMIT).toBe(6);
    expect(mocks.eventFindMany).toHaveBeenCalledWith({
      where: pastEventsNavWhere(now, 'evt_2027'),
      select: { slug: true, name: true },
      orderBy: [{ endDate: 'desc' }, { id: 'desc' }],
      take: PAST_EVENTS_NAV_LIMIT,
    });
  });

  it('drops the menu instead of failing the page when the read fails', async () => {
    mocks.eventFindMany.mockRejectedValue(new Error('db down'));
    await expect(loadPastEventsNav(null, now)).resolves.toEqual([]);
  });
});

describe('two-bar helpers (#1983)', () => {
  it('formats identity dates compactly in the event timezone', () => {
    expect(
      formatEventBarDates('2027-04-18T13:00:00Z', '2027-04-21T21:00:00Z', 'America/New_York')
    ).toBe('Apr 18–21');
    expect(
      formatEventBarDates('2027-04-30T13:00:00Z', '2027-05-02T21:00:00Z', 'America/New_York')
    ).toBe('Apr 30 – May 2');
    expect(
      formatEventBarDates('2026-12-30T13:00:00Z', '2027-01-02T21:00:00Z', 'America/New_York')
    ).toBe('Dec 30, 2026 – Jan 2, 2027');
    // 02:00 UTC on the 19th is still the 18th in New York.
    expect(
      formatEventBarDates('2027-04-19T02:00:00Z', '2027-04-19T03:00:00Z', 'America/New_York')
    ).toBe('Apr 18');
    expect(formatEventBarDates('2027-04-18T13:00:00Z', null, 'Not/AZone')).toBe('Apr 18');
    expect(formatEventBarDates(null, null)).toBeNull();
    expect(formatEventBarDates('not a date', null)).toBeNull();
  });

  it('appends Past events (omitted when empty) and Past speakers after the event nav', () => {
    const eventNav = [{ href: '/events/x/schedule', label: 'Schedule' }];
    expect(buildEventsBarEntries(eventNav, [])).toEqual([...eventNav, PAST_SPEAKERS_LINK]);
    expect(buildEventsBarEntries(eventNav, [{ slug: 'x-2026', name: 'X 2026' }])).toEqual([
      ...eventNav,
      { label: 'Past events', children: [{ href: '/events/x-2026', label: 'X 2026' }] },
      { href: '/speakers', label: 'Past speakers' },
    ]);
  });

  it('opens parent-site and subdomain links in the same tab, and everything else as configured', () => {
    const parent = 'https://www.brand.example.org';
    expect(isFamilyHref('https://brand.example.org/about', parent)).toBe(true);
    expect(isFamilyHref('https://events.brand.example.org/events/x', parent)).toBe(true);
    expect(isFamilyHref('https://evilbrand.example.org/', parent)).toBe(false);
    expect(isFamilyHref('https://brand.example.org.evil.test/', parent)).toBe(false);
    expect(isFamilyHref('http://brand.example.org/', parent)).toBe(false);
    expect(isFamilyHref('/news', parent)).toBe(false);

    expect(
      familyParentEntries(
        [
          {
            label: 'Events',
            children: [
              { href: 'https://brand.example.org/events', label: 'Local', external: true },
              { href: 'https://partner.example.com/', label: 'Partner', external: true },
            ],
          },
          { href: '/news', label: 'News' },
        ],
        parent
      )
    ).toEqual([
      {
        label: 'Events',
        children: [
          { href: 'https://brand.example.org/events', label: 'Local', external: false },
          { href: 'https://partner.example.com/', label: 'Partner', external: true },
        ],
      },
      { href: '/news', label: 'News' },
    ]);
  });

  it('trusts a stored parent URL only when it is absolute https', () => {
    expect(readParentSiteUrl(' https://brand.example.org ')).toBe('https://brand.example.org');
    expect(readParentSiteUrl('http://brand.example.org')).toBeNull();
    expect(readParentSiteUrl('/about')).toBeNull();
    expect(readParentSiteUrl(null)).toBeNull();
  });

  it("gives site-level pages the featured event's own nav and ticket CTA", () => {
    const brand: PublicBrandPayload = {
      eventSlug: 'x',
      name: 'X',
      logoUrl: null,
      registerCta: { href: '/events/x/register', external: false, label: 'Buy Tickets' },
      externalTicketUrl: null,
      showRegisterCta: true,
      cfpOpen: true,
      visualTemplate: DEFAULT_VISUAL_TEMPLATE,
      eventNavOverride: null,
    };
    expect(featuredEventBarState(brand)).toEqual({
      eventNav: publicEventNav('x', { externalTicketUrl: null, showRegister: true, cfpOpen: true }),
      cta: {
        href: '/events/x/register',
        external: false,
        label: 'Buy Tickets',
        ariaLabel: 'Buy tickets for this event',
      },
    });
    const override = [{ href: '/events/x/faq', label: 'FAQ' }];
    expect(
      featuredEventBarState({
        ...brand,
        eventNavOverride: override,
        registerCta: null,
        showRegisterCta: false,
      })
    ).toEqual({ eventNav: override, cta: null });
    expect(featuredEventBarState(null)).toEqual({ eventNav: [], cta: null });
  });
});
