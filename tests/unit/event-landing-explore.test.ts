/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import { TicketsSection } from '@/app/(public)/events/[eventSlug]/components/landing-sections/tickets';
import { getEventTypeCapabilities } from '@/lib/event-type';
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { EventLandingSectionsProps } from '@/app/(public)/events/[eventSlug]/components/landing-sections/_shared';
import { getReadableTextColor } from '@/lib/theme';
import { contrastRatio } from '@/lib/site-announcement';
import { buildExploreCards, MIN_EXPLORE_CARDS } from '@/lib/event-explore';
import { ExploreSection } from '@/app/(public)/events/[eventSlug]/components/landing-sections/explore';
import { MARQUEE_TWO_ROW_THRESHOLD, splitMarqueeRows, type MarqueeEntry } from '@/components/company-marquee';
import { buildEventPageDataAvailability, EVENT_PAGE_SECTION_KEYS, getDefaultSectionConfig, parseSectionConfig, sectionRowsToConfig, resolveSectionEntries, resolveEventPageConfig } from '@/lib/event-page-config';
type ExploreInput = Parameters<typeof buildExploreCards>[0];
const EMPTY: ExploreInput = { eventSlug: 'example-conf-2027', eventType: 'CONFERENCE', scheduleIsPublished: false, hasPublicScheduleContent: false, hasPublicSpeakerContent: false, sponsorsByTier: [], communityPartners: [], tracks: [], venue: null, hasTicketTypes: true, ticketSaleOpen: false, scholarshipOpen: false, };
const track = (id: string) => ({ id, name: `Track ${id}`, description: null, color: null });
const cardsFor = (overrides: Partial<ExploreInput> = {}) => buildExploreCards({ ...EMPTY, ...overrides });
const keysFor = (overrides: Partial<ExploreInput>) => cardsFor(overrides).map(card => card.key);
describe('buildExploreCards', () => {
  it('offers nothing for an event with no published content', () => { expect(buildExploreCards(EMPTY)).toEqual([]); expect(MIN_EXPLORE_CARDS).toBe(3); });
  it('links only to pages that have something behind them, with real counts', () => {
    const cards = cardsFor({
      scheduleIsPublished: true, hasPublicScheduleContent: true, hasPublicSpeakerContent: true, tracks: [track('a'), track('b')],
      venue: { name: 'Example Hall', city: 'Example City', state: 'EX' }, venueParkingInfo: 'Garage across the street.',
      hasFaq: true, scholarshipOpen: true, ticketSaleOpen: true, });
    expect(cards.map((card) => [card.key, card.href])).toEqual([
      ['schedule', '/events/example-conf-2027/schedule'], ['speakers', '/events/example-conf-2027/speakers'],
      ['tracks', '/events/example-conf-2027/tracks'], ['venue', '/events/example-conf-2027/venue'],
      ['faq', '/events/example-conf-2027/faq'], ['scholarships', '/events/example-conf-2027/scholarships'], ['tickets', '/events/example-conf-2027/register'], ]);
    expect(cards.map(({ title, body }) => [title, body])).toEqual([
      ['Schedule', 'Every session by day, room and track.'], ['Speakers', 'Who is on stage, what they work on and when to catch them.'],
      ['Tracks', 'Explore the topics that fit the work you do.'], ['Venue & travel', 'Example Hall. Address and parking information.'],
      ['FAQ', 'Answers to what attendees ask before they register.'], ['Scholarships', 'Apply for a seat if cost stands between you and the room.'],
      ['Register', 'Registration is open. Save your place.'], ]);
    expect(cards.find((card) => card.key === 'tracks')?.stat).toBe('2 tracks'); expect(cards.find((card) => card.key === 'venue')?.stat).toBe('Example City, EX');
  });
  it('hides the schedule when the published schedule has zero sessions', () => { expect(cardsFor({ scheduleIsPublished: true, hasPublicScheduleContent: false })).toEqual([]); });
  it('shows the schedule when at least one session is publicly visible', () => { expect(keysFor({ scheduleIsPublished: true, hasPublicScheduleContent: true })).toEqual(['schedule']); });
  it('hides the schedule until it is published and when the event type has no schedule page', () => { expect(cardsFor({ scheduleIsPublished: false })).toEqual([]); expect(cardsFor({ scheduleIsPublished: true, hasPublicScheduleContent: true, showScheduleCta: false })).toEqual([]); });
  it('hides tracks while the schedule is draft and shows them after publication', () => { expect(cardsFor({ scheduleIsPublished: false, tracks: [track('a')] })).toEqual([]); expect(keysFor({ scheduleIsPublished: true, tracks: [track('a')] })).toEqual(['tracks']); });
  it('sends the ticket card to an external seller in a new tab when one is configured', () => {
    const [card] = cardsFor({
      ticketSaleOpen: true, ticketCtaHref: 'https://tickets.example.com/conf', ticketCtaExternal: true, registerCtaLabel: 'Get tickets', });
    expect(card).toMatchObject({
      key: 'tickets', title: 'Get tickets', href: 'https://tickets.example.com/conf', external: true, });
  });
});
describe('explore section registration', () => {
  it('is a known section, always offered, and sits mid-page in the conference default', () => {
    expect(EVENT_PAGE_SECTION_KEYS).toContain('explore'); expect(buildEventPageDataAvailability({ explore: { ...EMPTY, hasFaq: true, scholarshipOpen: true, ticketSaleOpen: true } }).explore).toBe(true);
    const order = getDefaultSectionConfig('CONFERENCE').map((entry) => entry.key);
    expect(order[0]).toBe('hero'); expect(order.indexOf('speakers')).toBeLessThan(order.indexOf('explore')); expect(order.indexOf('explore')).toBeLessThan(order.indexOf('tickets')); expect([...order].sort()).toEqual([...EVENT_PAGE_SECTION_KEYS].sort());
  });
});
describe('splitMarqueeRows', () => {
  const entries: MarqueeEntry[] = Array.from({ length: 5 }, (_, index) => ({
    name: `Org ${index}`, imageUrl: null, kind: 'company', }));
  it('keeps one strip intact', () => { expect(splitMarqueeRows(entries, 1)).toEqual([entries]); });
  it('deals two rows alternately without losing or repeating an entry', () => { const [first, second] = splitMarqueeRows(entries, 2); expect(first.map((entry) => entry.name)).toEqual(['Org 0', 'Org 2', 'Org 4']); expect(second.map((entry) => entry.name)).toEqual(['Org 1', 'Org 3']); });
  it('never returns an empty second row', () => { expect(splitMarqueeRows(entries.slice(0, 1), 2)).toHaveLength(1); expect(MARQUEE_TWO_ROW_THRESHOLD).toBeGreaterThan(8); });
});
function rendered(overrides: Partial<EventLandingSectionsProps> = {}) {
  return renderToStaticMarkup(createElement(ExploreSection, { ...EMPTY, eventName: 'Example', resolved: { accentColor: null }, hasFaq: true, scholarshipOpen: true, venue: { name: 'Hall', city: '', state: '' }, ...overrides, } as EventLandingSectionsProps));
}
describe('Explore presentation contracts (#726)', () => {
  it.each([[11, 0], [12, 0], [13, 0], [0, 11], [0, 12], [0, 13], [11, 11], [12, 12], [40, 20]])(
    'never presents preview lengths as an exact organization total (%i paid, %i community)', (paid, community) => {
      const sponsors = Array.from({ length: paid }, (_, i) => ({
        id: `paid-${i}`, logoUrl: null, tier: { kind: i % 2 ? 'PAID' : 'ORGANIZING' }, sponsor: { companyName: `Paid ${i}`, logoUrl: null }, }));
      const partners = Array.from({ length: community }, (_, i) => ({
        id: `community-${i}`, logoUrl: null, companyName: `Community ${i}`, website: null, }));
      const card = buildExploreCards({ ...EMPTY, sponsorsByTier: sponsors.slice(0, 12), communityPartners: partners.slice(0, 12) })[0];
      expect(card).toMatchObject({ key: 'sponsors', title: 'Sponsors & partners', body: 'The organizations that make the event possible.', stat: null, href: '/events/example-conf-2027/sponsors' });
    }, );
  it.each([3, 4, 5, 6, 7, 8, 9])('packs %i cards without holes in a three-column row', (count) => {
    const all = {
      ...EMPTY, scheduleIsPublished: true, hasPublicScheduleContent: true, hasPublicSpeakerContent: true, tracks: [track('a')],
      sponsorsByTier: [{ id: 's', logoUrl: null, sponsor: { companyName: 'Org', logoUrl: null } }],
      venue: { name: 'Hall', city: '', state: '' }, hasFaq: count >= 6, scholarshipOpen: count >= 7, ticketSaleOpen: count >= 8,
      cfpPresentation: count === 9 ? { featureOff: false, copy: { state: 'open' } } : undefined, } as Partial<EventLandingSectionsProps>;
    if (count === 3) { all.sponsorsByTier = []; all.venue = null; }
    if (count === 4) all.venue = null;
    const html = rendered(all);
    if (count === 9) {
      expect(html).toContain('Speak</h3>'); expect(html).toContain('The call for proposals is open. Pitch a session.');
    }
    const spans = [...html.matchAll(/<li(?: class="([^"]*)")?>/g)].map((m) => m[1]?.includes('lg:col-span-3') ? 3 : m[1]?.includes('lg:col-span-2') ? 2 : 1);
    const tablet = [...html.matchAll(/<li(?: class="([^"]*)")?>/g)].map(m => m[1]?.includes('sm:col-span-2') ? 2 : 1);
    expect(tablet).toEqual([...Array(count - 1).fill(1), count % 2 ? 2 : 1]); expect(spans).toHaveLength(count); expect(spans).toEqual(count % 3 === 1 ? [...Array(count - 1).fill(1), 3] : count % 3 === 2 ? [2, ...Array(count - 1).fill(1)] : Array(count).fill(1));
    let occupied = 0;
    for (const span of spans) { expect(occupied + span).toBeLessThanOrEqual(3); occupied = (occupied + span) % 3; }
    expect(occupied).toBe(0);
  });
  it.each(['orbit', 'broadside'] as const)('respects the %s template and accessible accent badge', (visualTemplate) => {
    for (const accent of ['#000000', '#ffffff', '#0B1426', 'invalid']) {
      const html = rendered({ visualTemplate, resolved: { accentColor: accent } as EventLandingSectionsProps['resolved'] });
      expect(html).toContain(visualTemplate === 'broadside' ? 'bg-[#faf9f7]' : 'bg-[#0B1426]'); expect(html).toContain(visualTemplate === 'broadside' ? 'text-stone-950' : 'text-white');
      if (accent === 'invalid') expect(html).not.toContain('invalid');
      else {
        expect(html).toContain(`background-color:${accent};color:${getReadableTextColor(accent)}`); expect(contrastRatio(accent, getReadableTextColor(accent))).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
  it('requires opt-in for saved legacy layouts and preserves explicit Explore visibility', () => {
    expect(parseSectionConfig([{ key: 'hero', visible: false }]).find((s) => s.key === 'explore')?.visible).toBe(false); expect(sectionRowsToConfig([{ sectionKey: 'hero', position: 0, isVisible: true }])?.find((s) => s.key === 'explore')?.visible).toBe(false);
    for (const visible of [false, true]) {
      expect(parseSectionConfig([{ key: 'explore', visible }])[0]).toEqual({ key: 'explore', visible });
    }
    expect(parseSectionConfig(null).find((s) => s.key === 'explore')?.visible).toBe(true);
  });
  it.each([false, true])('aligns Explore availability and rendering when the third card is %s', scholarshipOpen => {
    const props = { ...EMPTY, hasFaq: true, venue: { name: 'Hall', city: '', state: '' }, scholarshipOpen };
    const data = buildEventPageDataAvailability({ explore: props }); expect(data.explore).toBe(scholarshipOpen); expect(Boolean(rendered(props as Partial<EventLandingSectionsProps>))).toBe(scholarshipOpen); const rows = [{ sectionKey: 'explore', position: 0, isVisible: true }]; expect(resolveSectionEntries(rows, null, 'CONFERENCE')[0]).toEqual({ key: 'explore', visible: true }); expect(resolveEventPageConfig(null, { name: 'Example' }, data, 'CONFERENCE', rows).sections.includes('explore')).toBe(scholarshipOpen);
  });
  it('renders nothing below three cards and renders the complete three-card tour', () => {
    expect(rendered({ hasFaq: false, scholarshipOpen: false, venue: null })).toBe(''); expect(rendered({ venue: null })).toBe('');
    const html = rendered();
    expect(html).toContain('Explore the event'); expect(html).toContain('Everything at Example'); expect(html).toContain('Venue &amp; travel'); expect(html).toContain('Hall. Address information.'); expect(html).toContain('FAQ'); expect(html).toContain('Answers to what attendees ask before they register.'); expect(html).toContain('Scholarships'); expect(html).toContain('Apply for a seat if cost stands between you and the room.'); expect(html).toContain('Open now');
  });
  it('describes venue address and only promises parking when parking information exists', () => {
    const withoutParking = rendered();
    expect(withoutParking).toContain('Hall. Address information.'); expect(withoutParking).not.toContain('Hall. Address and parking information.'); expect(withoutParking).not.toContain('where to stay');
    const withParking = rendered({ venueParkingInfo: 'Garage on Example Street.' });
    expect(withParking).toContain('Hall. Address and parking information.'); expect(withParking).not.toContain('where to stay');
  });
});
it('pairs custom Explore labels with their destination and suppresses full-capacity cards', () => {
  const resolved = { heroCtaLabel: 'Book a group package', heroCtaHref: 'https://partner.example/groups' } as EventLandingSectionsProps['resolved'];
  const custom = { ticketSaleOpen: true, resolved };
  expect(cardsFor(custom)[0]).toMatchObject({ title: 'Register', href: '/events/example-conf-2027/register', external: false }); expect(cardsFor({ ...custom, capacityExhausted: true })).toEqual([]);
  expect(cardsFor({ ...custom, resolved: { ...resolved, heroCtaHref: null } })[0]).toMatchObject({ title: 'Book a group package', href: '/events/example-conf-2027/register', external: false });
});
it.each([
  ['WEBINAR', "Register and we'll email you the link."], ['DINNER', 'Reserve your seat — capacity is limited for this seated dinner.'],
  ['MEETUP', 'RSVP so we can plan the space.'], ['COHORT', 'Join this cohort — enrollment is open for the next group.'],
  ['DESTINATION', 'Join us on location — registration is open for this retreat.'], ])('preserves the exact %s ticket detail only for native tickets', (eventType, detail) => {
  const capabilities = getEventTypeCapabilities(eventType);
  expect(capabilities.ticketsSectionBody).toBe(detail);
  for (const ticketCtaExternal of [false, true]) {
    const html = renderToStaticMarkup(createElement(TicketsSection, { ...EMPTY, ...capabilities, eventType, ticketCtaExternal, resolved: {} } as unknown as EventLandingSectionsProps));
    expect(html.includes(detail.replaceAll("'", '&#x27;'))).toBe(!ticketCtaExternal);
    if (ticketCtaExternal) expect(html).toContain('Registration is open. View ticket options.');
    if (!ticketCtaExternal && ['COHORT', 'DESTINATION'].includes(eventType)) expect(html.match(/<p\b[^>]*>(.*?)<\/p>/)?.[1]).toBe(detail);
  }
});
it('keeps the event configuration dependency boundary free of app JSX', () => { for (const path of ['src/lib/event-page-config.ts', 'src/lib/event-explore.ts']) expect(readFileSync(path, 'utf8')).not.toMatch(/from ['"](?:@\/(?:app|components)\/|react|lucide-react)/); });
