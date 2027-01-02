/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveCfpPublicCopy, resolveCfpPublicPresentation } from '@/lib/cfp-public-copy';
import { buildEventMetadata } from '@/lib/event-metadata';

const mocks = vi.hoisted(() => ({ findUnique: vi.fn(), getUser: vi.fn() }));
vi.mock('@/lib/db', () => ({
  prisma: { event: { findUnique: mocks.findUnique }, eventSponsor: { findMany: vi.fn(async () => []) } },
}));
vi.mock('@/lib/test-mode-server', () => ({ getCurrentUserOrTestIdentity: mocks.getUser }));
vi.mock('@/lib/cfp-past-talks', () => ({ loadPastTalkExamples: async () => [] }));
vi.mock('@/app/(public)/events/[eventSlug]/cfp/actions', () => ({ submitCfpProposal: vi.fn() }));
vi.mock('@/lib/speaker-linked-profiles', () => ({ loadLinkedSpeakerProfiles: async () => new Map() }));
vi.mock('@/lib/organization', () => ({ getOrganization: async () => null }));
vi.mock('@/lib/homepage-campaign-server', () => ({
  loadHomepageCampaignState: async () => ({ adopted: false, eventPlan: [] }),
}));
vi.mock('@/lib/homepage-render-context', () => ({ buildHomeRenderContext: vi.fn() }));
vi.mock('@/components/homepage-renderers', () => ({ RENDERERS: {} }));
vi.mock('@/lib/recording-event-server', () => ({ loadRecordingEventSession: async () => null }));
vi.mock('@/lib/referral-click-server', () => ({ captureReferralClickFromRequest: vi.fn() }));
vi.mock('@/app/(public)/events/[eventSlug]/event-wrapper', () => ({
  EventWrapper: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/components/testimonials-section', () => ({ TestimonialsSection: () => null }));
vi.mock('@/components/conference-reviews-section', () => ({ ConferenceReviewsSection: () => null }));
vi.mock('@/lib/testimonials', () => ({
  loadCrossEventHighlightedTestimonials: async () => [], loadEventApprovedTestimonials: async () => [],
}));
vi.mock('@/lib/event-reviews-data', () => ({
  loadPublicEventReviewSocialProof: async () => ({ averageRating: null, count: 0, nps: null, featured: [] }),
}));
vi.mock('@/lib/public-preview-queries', () => ({
  countEventPublishedSessions: async () => 0,
  loadEventAttendeeOrganizationsPage: async () => ({ items: [], nextCursor: null }),
  loadEventCommunityPartners: async () => [], loadEventFeaturedKeynotes: async () => [],
  loadEventFeaturedSessions: async () => [], loadEventFeaturedSpeakers: async () => [],
  loadEventPaidSponsors: async () => [],
}));
vi.mock('@/app/(public)/events/[eventSlug]/register/inventory', () => ({
  getTicketInventoryCounts: async () => new Map(),
}));

import LandingPage, { generateMetadata as landingMetadata } from '@/app/(public)/events/[eventSlug]/page';
import CfpPage, { generateMetadata as cfpMetadata } from '@/app/(public)/events/[eventSlug]/cfp/page';
import SpeakPage, { generateMetadata as speakMetadata } from '@/app/(public)/events/[eventSlug]/speak/page';
import SpeakersPage, { generateMetadata as speakersMetadata } from '@/app/(public)/events/[eventSlug]/speakers/page';

const NOW = new Date('2026-08-16T12:00:00Z');
const CLOSE = new Date('2027-02-01T00:00:00Z');
const PAST = new Date('2025-02-01T00:00:00Z');
function event(overrides: Record<string, unknown> = {}) {
  return {
    id: 'event-1', name: 'Example Conf', slug: 'example-conf', description: 'Builders together.',
    eventType: 'CONFERENCE', eventFormat: 'IN_PERSON', status: 'PUBLISHED', scheduleStatus: 'DRAFT',
    startDate: new Date('2027-05-30T00:00:00Z'), endDate: new Date('2027-06-01T00:00:00Z'),
    timezone: 'UTC', cfpOpen: true, cfpCloseDate: CLOSE, customDomain: 'conf.example.test',
    bannerUrl: null, logoUrl: null, venue: null, features: null, tracks: [], sessions: [],
    pageConfig: { aboutBody: 'About our conference.' },
    pageSections: [
      { sectionKey: 'hero', position: -1, isVisible: true },
      { sectionKey: 'about', position: 0, isVisible: true },
      { sectionKey: 'cfp', position: 1, isVisible: true },
    ],
    ticketTypes: [], _count: { registrations: 0, volunteerNeeds: 0 },
    ticketSaleOpen: false, scholarshipOpen: false, externalTicketUrl: null,
    totalCapacity: null, demoMode: false, agentEnabled: false, reviewIcon: null,
    sizzleVideoUrl: null, sizzlePosterUrl: null, themeAccentColor: null, themePrimaryColor: null,
    ...overrides,
  };
}
const fixtures = [
  { name: 'featureOff', patch: { eventType: 'MEETUP', cfpOpen: false }, state: null },
  { name: 'cancelled', patch: { status: 'CANCELLED' }, state: 'closed' },
  { name: 'completed', patch: { status: 'COMPLETED' }, state: 'closed' },
  { name: 'eventEnded', patch: { endDate: PAST }, state: 'closed' },
  { name: 'notOpenYet', patch: { cfpOpen: false }, state: 'not-open-yet' },
  { name: 'openWithCloseDate', patch: {}, state: 'open' },
  { name: 'openWithoutCloseDate', patch: { cfpCloseDate: null }, state: 'open' },
  { name: 'closedWithCloseDate', patch: { cfpCloseDate: PAST }, state: 'closed' },
  { name: 'closedWithoutCloseDate', patch: { status: 'COMPLETED', cfpCloseDate: null }, state: 'closed' },
] as const;
const surfaces = [
  ['landing', LandingPage], ['cfp', CfpPage], ['speak', SpeakPage], ['speakers', SpeakersPage],
] as const;
const params = (slug = 'example-conf') => Promise.resolve({ eventSlug: slug });
const escaped = (text: string) => renderToStaticMarkup(createElement('span', null, text)).slice(6, -7);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW });
  mocks.getUser.mockResolvedValue({ id: 'user-1', email: 'ada@example.test', firstName: 'Ada' });
});
afterEach(() => vi.useRealTimers());

describe.each(surfaces)('%s: real rendered CFP presentation', (surface, Page) => {
    it.each(fixtures)('$name', async ({ patch, state }) => {
      const row = event(patch);
      mocks.findUnique.mockResolvedValue(row);
      const html = renderToStaticMarkup(await Page({ params: params() }));
      if (surface === 'landing') expect(html).toContain('About our conference.');
      if (state === null) {
        expect(html).not.toMatch(/data-cfp-state|call for proposals|CFP|Submit a [Tt]alk|speaker interest|cfp-invitation/i);
        expect(html).not.toContain('/example-conf/cfp');
        expect(html).not.toContain('/example-conf/speak');
        expect(html).not.toContain('name="firstName"');
        expect(html).not.toContain('id="speak-email"');
        return;
      }
      const copy = resolveCfpPublicCopy({ ...row, now: NOW });
      expect(copy.state).toBe(state);
      expect(html).toContain(`data-cfp-state="${state}"`);
      expect(html).toContain(`data-cfp-tense="${copy.tense}"`);
      expect(html).toContain(escaped(copy.body));
      expect(html).not.toContain('Fall 2026');
      expect(html).not.toContain('Submissions are open.');
      if (state === 'open') {
        if (surface === 'cfp') expect(html).toContain('name="firstName"');
        else expect(html).toContain('href="/events/example-conf/cfp"');
        expect(html).not.toContain('id="speak-email"');
      } else {
        expect(html).not.toContain('href="/events/example-conf/cfp"');
        expect(html).not.toContain('name="firstName"');
        expect(html).not.toContain('/sign-up?redirect_url=');
        if (surface === 'speak') {
          expect(html.includes('id="speak-email"')).toBe(copy.showInterestList);
          expect(html.includes('Notify me when CFP opens')).toBe(copy.showInterestList);
          if (copy.showInterestList) expect(html).toContain(escaped("Leave your email and we'll send one note when submissions open. The call for proposals hasn't opened yet."));
        } else {
          expect(html.includes('href="/events/example-conf/speak"')).toBe(copy.showInterestList);
        }
      }
      if (surface === 'speak' && row.status === 'CANCELLED') {
        expect(html).toContain('Example Conf has been cancelled.');
        expect(html).toContain('Back to event');
      }
      if (surface === 'speakers' && ['cancelled', 'completed', 'eventEnded', 'closedWithoutCloseDate'].includes(fixtures.find(f => f.patch === patch)!.name)) {
        expect(html).toContain('No speakers are listed for this event.');
        expect(html).not.toContain('will be announced after selections');
      }
    });

    it('hides an otherwise open CFP when capability is off', async () => {
      mocks.findUnique.mockResolvedValue(event({ eventType: 'MEETUP' }));
      const html = renderToStaticMarkup(await Page({ params: params() }));
      expect(html).not.toMatch(/data-cfp-state|call for proposals|CFP|Submit a [Tt]alk|speaker interest|cfp-invitation/i);
      expect(html).not.toContain('/example-conf/cfp');
      expect(html).not.toContain('/example-conf/speak');
    });

    it.each([new Date('invalid'), 'not-a-date', null])('normalizes stored optional date %s', async (cfpCloseDate) => {
      mocks.findUnique.mockResolvedValue(event({ cfpCloseDate }));
      const html = renderToStaticMarkup(await Page({ params: params() }));
      expect(html).toContain('The call for proposals is open.');
      expect(html).not.toMatch(/It closes on|Invalid Date|closed on/);
    });

    it('tracks edits and the exact boundary without leaking another event', async () => {
      let first = event();
      const second = event({ id: 'event-2', slug: 'second', name: 'Second Event', cfpOpen: false });
      mocks.findUnique.mockImplementation(async ({ where }) => where.slug === 'second' ? second : first);
      const secondBefore = renderToStaticMarkup(await Page({ params: params('second') }));
      for (const [offset, state] of [[-1, 'open'], [0, 'open'], [1, 'closed']] as const) {
        vi.setSystemTime(new Date(CLOSE.getTime() + offset));
        expect(renderToStaticMarkup(await Page({ params: params() }))).toContain(`data-cfp-state="${state}"`);
      }
      vi.setSystemTime(NOW);
      for (const [patch, state, body] of [
        [{ cfpCloseDate: PAST }, 'closed', 'The call for proposals closed on 31 January 2025.'],
        [{ cfpCloseDate: CLOSE }, 'open', 'The call for proposals is open. It closes on 31 January 2027.'],
        [{ cfpCloseDate: new Date('2027-03-01T00:00:00Z') }, 'open', 'The call for proposals is open. It closes on 28 February 2027.'],
        [{ cfpOpen: false }, 'not-open-yet', "The call for proposals hasn't opened yet."],
      ] as const) {
        first = { ...first, ...patch };
        const html = renderToStaticMarkup(await Page({ params: params() }));
        expect(html).toContain(`data-cfp-state="${state}"`);
        expect(html).toContain(escaped(body));
        expect(renderToStaticMarkup(await Page({ params: params('second') }))).toBe(secondBefore);
      }
    });
});

describe('wrapper capability boundary', () => {
  it.each([true, false])('featureOff overrides cfpOpen=%s', (cfpOpen) => {
    expect(resolveCfpPublicPresentation({ showCfp: false, cfpOpen, cfpCloseDate: null, now: NOW }))
      .toEqual({ featureOff: true });
  });
  it.each(fixtures.slice(1))('preserves the oracle for $name', ({ patch }) => {
    const input = { ...event(patch), now: NOW };
    expect(resolveCfpPublicPresentation({ ...input, showCfp: true }))
      .toEqual({ featureOff: false, copy: resolveCfpPublicCopy(input) });
  });
});

describe('real exported metadata', () => {
  const metadataPages = [
    ['Call for Proposals', '/cfp', cfpMetadata],
    ['Call for Speakers', '/speak', speakMetadata],
    ['Speakers', '/speakers', speakersMetadata],
  ] as const;
  const rows = [
    [{}, 'Submit a talk proposal for Example Conf by 31 January 2027.', 'Speak at Example Conf. Submit a proposal by 31 January 2027.'],
    [{ cfpCloseDate: null }, 'Submit a talk proposal for Example Conf.', 'Speak at Example Conf. Submissions are open.'],
    [{ cfpCloseDate: new Date('invalid') }, 'Submit a talk proposal for Example Conf.', 'Speak at Example Conf. Submissions are open.'],
    [{ cfpOpen: false }, "The call for proposals for Example Conf hasn't opened yet.", 'Speak at Example Conf. Get notified when the CFP opens.'],
    [{ cfpCloseDate: PAST }, 'The call for proposals for Example Conf is closed.', 'Speak at Example Conf. The call for proposals is closed.'],
    [{ status: 'CANCELLED' }, 'The call for proposals for Example Conf is closed.', 'Speak at Example Conf. The call for proposals is closed.'],
    [{ status: 'COMPLETED' }, 'The call for proposals for Example Conf is closed.', 'Speak at Example Conf. The call for proposals is closed.'],
    [{ endDate: PAST }, 'The call for proposals for Example Conf is closed.', 'Speak at Example Conf. The call for proposals is closed.'],
    [{ eventType: 'MEETUP', cfpOpen: false }, null, null],
  ] as const;
  describe.each(metadataPages)('%s metadata', (section, path, generate) => {
    it.each(rows)('renders metadata for %#', async (patch, cfpDescription, speakDescription) => {
      const row = event(patch);
      mocks.findUnique.mockImplementation(async ({ select }) => Object.fromEntries(
        Object.keys(select).map(key => [key, row[key as keyof typeof row]]),
      ));
      const meta = await generate({ params: params() });
      const title = `${section} — Example Conf`;
      const description = section === 'Speakers' ? 'Meet the speakers at Example Conf'
        : (section === 'Call for Proposals' ? cfpDescription : speakDescription) ?? buildEventMetadata(row).description;
      expect(meta).toMatchObject({
        title, description,
        openGraph: { title, description }, twitter: { title, description },
        alternates: { canonical: `https://conf.example.test${path}` },
      });
    });
    it('isolates event edits', async () => {
      let first = event();
      const second = event({ slug: 'second', name: 'Second Event', cfpOpen: false });
      mocks.findUnique.mockImplementation(async ({ where }) => where.slug === 'second' ? second : first);
      const before = await generate({ params: params('second') });
      first = event({ cfpCloseDate: PAST });
      await generate({ params: params() });
      expect(await generate({ params: params('second') })).toEqual(before);
    });
  });
  it('landing makes no CFP claim', async () => {
    mocks.findUnique.mockResolvedValue(event());
    const open = await landingMetadata({ params: params() });
    mocks.findUnique.mockResolvedValue(event({ cfpCloseDate: PAST }));
    expect(await landingMetadata({ params: params() })).toEqual(open);
    expect(open.description).not.toMatch(/CFP|proposal|submit/i);
  });
});
