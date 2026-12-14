/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import { EventType } from '@prisma/client';
import {
  EVENT_TYPES,
  EVENT_TYPE_META,
  EVENT_TYPE_OPTIONS,
  EVENT_TYPE_SECTION_KEYS,
  eventPrefersVirtual,
  filterOrganizerNavForEventType,
  getDefaultSectionEntriesForEventType,
  getEventTypeBadgeClassName,
  getEventTypeCapabilities,
  getEventTypeHelpText,
  getEventTypeLabel,
  getEventTypePresentation,
  getSuggestedEventFormat,
  isEventType,
  isSectionVisibleByDefaultForEventType,
  normalizeEventType,
} from '../../src/lib/event-type';
import {
  getDefaultSectionConfig,
  parseSectionConfig,
  resolveEventPageConfig,
} from '../../src/lib/event-page-config';

/** Shared organizer nav fixture for filter/relabel tests. */
const ORGANIZER_NAV = [
  { segment: 'overview', name: 'Overview' },
  { segment: 'schedule', name: 'Schedule' },
  { segment: 'cfp', name: 'CFP' },
  { segment: 'sponsorship', name: 'Sponsors' },
  { segment: 'tickets', name: 'Tickets' },
  { segment: 'virtual', name: 'Virtual' },
] as const;

describe('event-type helpers (#117)', () => {
  it('covers every Prisma EventType with label + help text + badge', () => {
    // Derive expected set from the generated Prisma client — do not hardcode.
    // Fails automatically when a new enum value is added without EVENT_TYPES.
    const prismaValues = Object.values(EventType);
    expect(EVENT_TYPES).toEqual(
      expect.arrayContaining(prismaValues as string[])
    );
    expect(EVENT_TYPES).toHaveLength(prismaValues.length);
    // Bidirectional: no orphan keys in EVENT_TYPES either.
    expect(prismaValues).toEqual(
      expect.arrayContaining([...EVENT_TYPES] as string[])
    );

    for (const value of EVENT_TYPES) {
      expect(EVENT_TYPE_META[value].value).toBe(value);
      expect(EVENT_TYPE_META[value].label.length).toBeGreaterThan(0);
      expect(EVENT_TYPE_META[value].helpText.length).toBeGreaterThan(0);
      expect(EVENT_TYPE_META[value].badgeClassName.length).toBeGreaterThan(0);
      expect(EVENT_TYPE_META[value].badgeClassName).toMatch(/bg-/);
    }

    expect(EVENT_TYPE_OPTIONS).toHaveLength(EVENT_TYPES.length);
    expect(EVENT_TYPE_OPTIONS.map((o) => o.value)).toEqual([...EVENT_TYPES]);
  });

  it('maps types to human labels', () => {
    expect(getEventTypeLabel('CONFERENCE')).toBe('Conference');
    expect(getEventTypeLabel('VIRTUAL')).toBe('Virtual');
    expect(getEventTypeLabel('DINNER')).toBe('Dinner');
    expect(getEventTypeLabel('COHORT')).toBe('Cohort');
    expect(getEventTypeLabel('DESTINATION')).toBe('Destination');
    expect(getEventTypeLabel('MEETUP')).toBe('Meetup');
    expect(getEventTypeLabel('WEBINAR')).toBe('Webinar');
    expect(getEventTypeLabel(null)).toBe('Conference');
    expect(getEventTypeLabel(undefined)).toBe('Conference');
    expect(getEventTypeLabel('UNKNOWN_TYPE')).toBe('Unknown Type');
  });

  it('returns help text and badge classes per type', () => {
    expect(getEventTypeHelpText('DINNER')).toMatch(/seated/i);
    expect(getEventTypeHelpText('COHORT')).toMatch(/enrollment|mastermind/i);
    expect(getEventTypeHelpText('MEETUP')).toMatch(/RSVP|community|venue/i);
    expect(getEventTypeHelpText('WEBINAR')).toMatch(/online|session|register/i);
    expect(getEventTypeHelpText(null)).toBe(
      EVENT_TYPE_META.CONFERENCE.helpText
    );
    expect(getEventTypeBadgeClassName('VIRTUAL')).toBe(
      EVENT_TYPE_META.VIRTUAL.badgeClassName
    );
    expect(getEventTypeBadgeClassName('MEETUP')).toBe(
      EVENT_TYPE_META.MEETUP.badgeClassName
    );
    expect(getEventTypeBadgeClassName('WEBINAR')).toBe(
      EVENT_TYPE_META.WEBINAR.badgeClassName
    );
    expect(getEventTypeBadgeClassName('nope')).toBe(
      EVENT_TYPE_META.CONFERENCE.badgeClassName
    );
  });

  it('gates tracks/expo presentation for dinner and cohort', () => {
    expect(getEventTypePresentation('CONFERENCE')).toMatchObject({
      showTracksSection: true,
      showExpoOrBoothSurfaces: true,
      tracksSectionTitle: 'Conference Tracks',
    });

    expect(getEventTypePresentation('DINNER')).toMatchObject({
      showTracksSection: false,
      showExpoOrBoothSurfaces: false,
    });

    expect(getEventTypePresentation('COHORT')).toMatchObject({
      showTracksSection: false,
      showExpoOrBoothSurfaces: false,
    });

    expect(getEventTypePresentation('DESTINATION')).toMatchObject({
      showTracksSection: true,
      showExpoOrBoothSurfaces: false,
      tracksSectionTitle: 'Program Tracks',
    });

    expect(getEventTypePresentation('VIRTUAL').tracksSectionTitle).toBe(
      'Tracks'
    );
    expect(getEventTypePresentation(undefined).showTracksSection).toBe(true);
  });

  it('validates EventType strings', () => {
    expect(isEventType('CONFERENCE')).toBe(true);
    expect(isEventType('DINNER')).toBe(true);
    expect(isEventType('MEETUP')).toBe(true);
    expect(isEventType('WEBINAR')).toBe(true);
    expect(isEventType('')).toBe(false);
    expect(isEventType('conference')).toBe(false);
    expect(isEventType('CONCERT')).toBe(false);
    expect(isEventType(null)).toBe(false);
    expect(isEventType(undefined)).toBe(false);
    expect(isEventType(123)).toBe(false);
  });

  it('normalizeEventType returns known types and falls back to CONFERENCE', () => {
    expect(normalizeEventType('MEETUP')).toBe('MEETUP');
    expect(normalizeEventType('WEBINAR')).toBe('WEBINAR');
    expect(normalizeEventType('CONFERENCE')).toBe('CONFERENCE');
    expect(normalizeEventType('VIRTUAL')).toBe('VIRTUAL');
    expect(normalizeEventType('DINNER')).toBe('DINNER');
    expect(normalizeEventType('COHORT')).toBe('COHORT');
    expect(normalizeEventType('DESTINATION')).toBe('DESTINATION');
    expect(normalizeEventType('CONCERT')).toBe('CONFERENCE');
    expect(normalizeEventType('junk')).toBe('CONFERENCE');
    expect(normalizeEventType(null)).toBe('CONFERENCE');
    expect(normalizeEventType(undefined)).toBe('CONFERENCE');
    expect(normalizeEventType('')).toBe('CONFERENCE');
  });
});

describe('event-type capabilities + section defaults (#117)', () => {
  const ALL_DATA = {
    hero: true,
    about: true,
    schedule: true,
    speakers: true,
    sponsors: true,
    tickets: true,
    cfp: true,
    scholarships: true,
    tracks: true,
    sizzle: true,
    keynotes: true,
    reviews: true,
    recap: true,
  };

  it('defines capabilities + complete section entries for every EventType', () => {
    for (const type of EVENT_TYPES) {
      const caps = getEventTypeCapabilities(type);
      expect(caps.tracksSectionTitle.length).toBeGreaterThan(0);
      expect(caps.scheduleSectionTitle.length).toBeGreaterThan(0);
      expect(caps.scheduleCtaLabel.length).toBeGreaterThan(0);
      expect(caps.registerCtaLabel.length).toBeGreaterThan(0);
      expect(caps.ticketsSectionTitle.length).toBeGreaterThan(0);
      expect(caps.ticketsSectionBody.length).toBeGreaterThan(0);
      expect(Object.keys(caps.defaultSectionVisibility).sort()).toEqual(
        [...EVENT_TYPE_SECTION_KEYS].sort()
      );

      const entries = getDefaultSectionEntriesForEventType(type);
      // Every section key exactly once — no duplicates, none dropped.
      expect(entries).toHaveLength(EVENT_TYPE_SECTION_KEYS.length);
      expect(new Set(entries.map((e) => e.key)).size).toBe(
        EVENT_TYPE_SECTION_KEYS.length
      );
      expect(entries.map((e) => e.key).sort()).toEqual(
        [...EVENT_TYPE_SECTION_KEYS].sort()
      );

      // Visibility is a flag, not an omission — hidden sections stay in the list.
      for (const key of EVENT_TYPE_SECTION_KEYS) {
        const entry = entries.find((e) => e.key === key);
        expect(entry).toBeDefined();
        expect(entry!.visible).toBe(
          isSectionVisibleByDefaultForEventType(key, type)
        );
        expect(entry!.visible).toBe(
          caps.defaultSectionVisibility[key] !== false
        );
      }
    }
  });

  it('Dinner defaults hide CFP, tracks, and sponsors', () => {
    const caps = getEventTypeCapabilities('DINNER');
    expect(caps.showCfp).toBe(false);
    expect(caps.showSponsors).toBe(false);
    expect(caps.showTracksSection).toBe(false);
    expect(caps.showScheduleCta).toBe(false);
    expect(caps.registerCtaLabel).toBe('RSVP');
    expect(caps.hideOrganizerNavSegments).toEqual(
      expect.arrayContaining(['cfp', 'sponsorship'])
    );

    expect(isSectionVisibleByDefaultForEventType('cfp', 'DINNER')).toBe(false);
    expect(isSectionVisibleByDefaultForEventType('tracks', 'DINNER')).toBe(
      false
    );
    expect(isSectionVisibleByDefaultForEventType('sponsors', 'DINNER')).toBe(
      false
    );
    expect(isSectionVisibleByDefaultForEventType('tickets', 'DINNER')).toBe(
      true
    );
    expect(isSectionVisibleByDefaultForEventType('hero', 'DINNER')).toBe(true);

    const resolved = resolveEventPageConfig(
      null,
      { name: 'Founders Dinner' },
      ALL_DATA,
      'DINNER'
    );
    expect(resolved.sections).not.toContain('cfp');
    expect(resolved.sections).not.toContain('tracks');
    expect(resolved.sections).not.toContain('sponsors');
    expect(resolved.sections).toContain('hero');
    expect(resolved.sections).toContain('tickets');
    // Tickets before schedule for dinner defaults.
    expect(resolved.sections.indexOf('tickets')).toBeLessThan(
      resolved.sections.indexOf('schedule')
    );
  });

  it('Cohort defaults hide CFP/sponsors and use meetings terminology', () => {
    const caps = getEventTypeCapabilities('COHORT');
    expect(caps.showCfp).toBe(false);
    expect(caps.showSponsors).toBe(false);
    expect(caps.showTracksSection).toBe(false);
    expect(caps.scheduleSectionTitle).toMatch(/meeting/i);
    expect(caps.scheduleCtaLabel).toMatch(/meeting/i);
    expect(caps.registerCtaLabel).toBe('Enroll');
    expect(caps.organizerNavLabels.schedule).toBe('Meetings');
    expect(caps.hideOrganizerNavSegments).toEqual(
      expect.arrayContaining(['cfp', 'sponsorship'])
    );

    const resolved = resolveEventPageConfig(
      null,
      { name: 'Operator Cohort' },
      ALL_DATA,
      'COHORT'
    );
    expect(resolved.sections).not.toContain('cfp');
    expect(resolved.sections).not.toContain('sponsors');
    expect(resolved.sections).not.toContain('tracks');
    expect(resolved.sections).toContain('schedule');
    expect(resolved.sections).toContain('tickets');
  });

  it('Destination emphasizes venue and hides CFP/sponsors by default', () => {
    const caps = getEventTypeCapabilities('DESTINATION');
    expect(caps.emphasizeVenue).toBe(true);
    expect(caps.showCfp).toBe(false);
    expect(caps.showSponsors).toBe(false);
    expect(caps.showTracksSection).toBe(true);
    expect(caps.hideOrganizerNavSegments).toContain('cfp');
    expect(caps.hideOrganizerNavSegments).not.toContain('sponsorship');

    const resolved = resolveEventPageConfig(
      null,
      { name: 'Mountain Retreat' },
      ALL_DATA,
      'DESTINATION'
    );
    expect(resolved.sections).not.toContain('cfp');
    expect(resolved.sections).not.toContain('sponsors');
    expect(resolved.sections).toContain('tracks');
    expect(resolved.sections).toContain('schedule');
  });

  it('Virtual prefers virtual delivery and keeps conference-like sections', () => {
    const caps = getEventTypeCapabilities('VIRTUAL');
    expect(caps.preferVirtual).toBe(true);
    expect(getSuggestedEventFormat('VIRTUAL')).toBe('VIRTUAL');
    expect(getSuggestedEventFormat('CONFERENCE')).toBeNull();
    expect(caps.showCfp).toBe(true);
    expect(caps.showSponsors).toBe(true);
    expect(caps.hideOrganizerNavSegments).not.toContain('virtual');

    const resolved = resolveEventPageConfig(
      null,
      { name: 'Online Summit' },
      ALL_DATA,
      'VIRTUAL'
    );
    expect(resolved.sections).toContain('cfp');
    expect(resolved.sections).toContain('sponsors');
    expect(resolved.sections).toContain('schedule');
  });

  it('pins the complete unsaved Virtual section order with Explore after speakers', () => {
    expect(
      getDefaultSectionEntriesForEventType('VIRTUAL').map(({ key }) => key)
    ).toEqual([
      'hero',
      'about',
      'schedule',
      'speakers',
      'explore',
      'tickets',
      'cfp',
      'sponsors',
      'scholarships',
      'tracks',
      'sizzle',
      'keynotes',
      'reviews',
      'recap',
      'travel',
    ]);
  });

  it('Conference keeps full multi-session defaults', () => {
    const caps = getEventTypeCapabilities('CONFERENCE');
    expect(caps.showCfp).toBe(true);
    expect(caps.showSponsors).toBe(true);
    expect(caps.showTracksSection).toBe(true);
    expect(caps.showScheduleCta).toBe(true);
    expect(caps.preferVirtual).toBe(false);
    expect(caps.emphasizeVenue).toBe(false);
    expect(caps.registerCtaLabel).toBe('Register');
    expect(caps.ticketsSectionTitle).toBe('Tickets');
    expect(caps.hideOrganizerNavSegments).toEqual([]);
    expect(getSuggestedEventFormat('CONFERENCE')).toBeNull();

    const entries = getDefaultSectionConfig('CONFERENCE');
    expect(entries.every((e) => e.visible)).toBe(true);

    const resolved = resolveEventPageConfig(
      null,
      { name: 'Example Conf' },
      ALL_DATA,
      'CONFERENCE'
    );
    expect(resolved.sections).toEqual(
      expect.arrayContaining([
        'hero',
        'schedule',
        'speakers',
        'sponsors',
        'cfp',
        'tracks',
        'tickets',
      ])
    );
  });

  it('honors explicit organizer section config over type defaults', () => {
    // Dinner defaults hide sponsors, but organizer can re-enable them.
    const resolved = resolveEventPageConfig(
      {
        sections: [
          { key: 'hero', visible: true },
          { key: 'sponsors', visible: true },
          { key: 'cfp', visible: false },
        ],
      },
      { name: 'Dinner with sponsors' },
      ALL_DATA,
      'DINNER'
    );
    expect(resolved.sections).toContain('sponsors');
    expect(resolved.sections).not.toContain('cfp');
  });

  it('parseSectionConfig uses type-aware defaults when sections is null', () => {
    const dinner = parseSectionConfig(null, 'DINNER');
    expect(dinner.find((e) => e.key === 'cfp')?.visible).toBe(false);
    expect(dinner.find((e) => e.key === 'tracks')?.visible).toBe(false);
    expect(dinner.find((e) => e.key === 'tickets')?.visible).toBe(true);

    const conference = parseSectionConfig(null, 'CONFERENCE');
    expect(conference.every((e) => e.visible)).toBe(true);

    // Null type falls back to conference (all visible).
    const unknown = parseSectionConfig(null, null);
    expect(unknown.every((e) => e.visible)).toBe(true);
  });

  it('eventPrefersVirtual aligns type VIRTUAL with format VIRTUAL/HYBRID', () => {
    expect(
      eventPrefersVirtual({ eventType: 'VIRTUAL', eventFormat: 'IN_PERSON' })
    ).toBe(true);
    expect(
      eventPrefersVirtual({ eventType: 'CONFERENCE', eventFormat: 'VIRTUAL' })
    ).toBe(true);
    expect(
      eventPrefersVirtual({ eventType: 'CONFERENCE', eventFormat: 'HYBRID' })
    ).toBe(true);
    expect(
      eventPrefersVirtual({ eventType: 'DINNER', eventFormat: 'IN_PERSON' })
    ).toBe(false);
    expect(
      eventPrefersVirtual({ eventType: 'MEETUP', eventFormat: 'IN_PERSON' })
    ).toBe(false);
  });

  it('filterOrganizerNavForEventType hides and renames tabs', () => {
    const nav = [...ORGANIZER_NAV];

    const dinner = filterOrganizerNavForEventType(nav, 'DINNER');
    expect(dinner.map((n) => n.segment)).toEqual([
      'overview',
      'schedule',
      'tickets',
      'virtual',
    ]);
    expect(dinner.find((n) => n.segment === 'schedule')?.name).toBe(
      'Dinner plan'
    );
    expect(dinner.find((n) => n.segment === 'tickets')?.name).toBe('RSVPs');

    const cohort = filterOrganizerNavForEventType(nav, 'COHORT');
    expect(cohort.map((n) => n.segment)).not.toContain('cfp');
    expect(cohort.map((n) => n.segment)).not.toContain('sponsorship');
    expect(cohort.find((n) => n.segment === 'schedule')?.name).toBe('Meetings');
    expect(cohort.find((n) => n.segment === 'tickets')?.name).toBe(
      'Enrollment'
    );

    const conference = filterOrganizerNavForEventType(nav, 'CONFERENCE');
    expect(conference).toHaveLength(nav.length);
    expect(conference.find((n) => n.segment === 'schedule')?.name).toBe(
      'Schedule'
    );

    const destination = filterOrganizerNavForEventType(nav, 'DESTINATION');
    expect(destination.map((n) => n.segment)).not.toContain('cfp');
    expect(destination.map((n) => n.segment)).toContain('sponsorship');
  });
});

describe('WEBINAR event type', () => {
  it('is a single-session virtual registration surface (no schedule CTA)', () => {
    const caps = getEventTypeCapabilities('WEBINAR');

    expect(caps.showScheduleCta).toBe(false);
    expect(caps.preferVirtual).toBe(true);
    expect(getSuggestedEventFormat('WEBINAR')).toBe('VIRTUAL');
    expect(
      eventPrefersVirtual({ eventType: 'WEBINAR', eventFormat: 'IN_PERSON' })
    ).toBe(true);

    expect(caps.showTracksSection).toBe(false);
    expect(caps.showCfp).toBe(false);
    expect(caps.emphasizeVenue).toBe(false);
    expect(caps.showSponsors).toBe(true);

    expect(caps.registerCtaLabel).toBe('Save your seat');
    expect(caps.ticketsSectionTitle).toBe('Registration');
    expect(caps.hideOrganizerNavSegments).toContain('cfp');
    expect(caps.organizerNavLabels.schedule).toBe('Run of show');
    expect(caps.organizerNavLabels.tickets).toBe('Registrations');
  });

  it('hides tracks, cfp, and scholarships by default but keeps them in entries', () => {
    expect(isSectionVisibleByDefaultForEventType('tracks', 'WEBINAR')).toBe(
      false
    );
    expect(isSectionVisibleByDefaultForEventType('cfp', 'WEBINAR')).toBe(false);
    expect(
      isSectionVisibleByDefaultForEventType('scholarships', 'WEBINAR')
    ).toBe(false);
    expect(isSectionVisibleByDefaultForEventType('tickets', 'WEBINAR')).toBe(
      true
    );
    expect(isSectionVisibleByDefaultForEventType('schedule', 'WEBINAR')).toBe(
      true
    );

    const entries = getDefaultSectionEntriesForEventType('WEBINAR');
    expect(entries).toHaveLength(EVENT_TYPE_SECTION_KEYS.length);
    expect(new Set(entries.map((e) => e.key)).size).toBe(
      EVENT_TYPE_SECTION_KEYS.length
    );
    // Hidden sections are still present (visibility flag, not omission).
    expect(entries.find((e) => e.key === 'cfp')).toEqual({
      key: 'cfp',
      visible: false,
    });
    expect(entries.find((e) => e.key === 'tracks')).toEqual({
      key: 'tracks',
      visible: false,
    });
    expect(entries.find((e) => e.key === 'scholarships')).toEqual({
      key: 'scholarships',
      visible: false,
    });

    for (const key of EVENT_TYPE_SECTION_KEYS) {
      const entry = entries.find((e) => e.key === key)!;
      expect(entry.visible).toBe(
        isSectionVisibleByDefaultForEventType(key, 'WEBINAR')
      );
    }

    // Registration leads after hero/about for webinars.
    expect(entries.map((e) => e.key).slice(0, 4)).toEqual([
      'hero',
      'about',
      'tickets',
      'speakers',
    ]);
  });

  it('filterOrganizerNavForEventType hides cfp and keeps sponsorship', () => {
    const nav = [...ORGANIZER_NAV];
    const filtered = filterOrganizerNavForEventType(nav, 'WEBINAR');
    expect(filtered.map((n) => n.segment)).not.toContain('cfp');
    expect(filtered.map((n) => n.segment)).toContain('sponsorship');
    expect(filtered.find((n) => n.segment === 'schedule')?.name).toBe(
      'Run of show'
    );
    expect(filtered.find((n) => n.segment === 'tickets')?.name).toBe(
      'Registrations'
    );
  });
});

describe('MEETUP event type', () => {
  it('is venue-led RSVP with agenda terminology (not virtual-first)', () => {
    const caps = getEventTypeCapabilities('MEETUP');

    expect(caps.emphasizeVenue).toBe(true);
    expect(caps.preferVirtual).toBe(false);
    expect(getSuggestedEventFormat('MEETUP')).toBeNull();
    expect(
      eventPrefersVirtual({ eventType: 'MEETUP', eventFormat: 'IN_PERSON' })
    ).toBe(false);

    expect(caps.registerCtaLabel).toBe('RSVP');
    expect(caps.ticketsSectionTitle).toBe('RSVP');
    expect(caps.scheduleSectionTitle).toBe('Agenda');
    expect(caps.scheduleCtaLabel).toBe('View agenda');

    expect(caps.showTracksSection).toBe(false);
    expect(caps.showCfp).toBe(false);
    expect(caps.showSponsors).toBe(true);
    expect(caps.hideOrganizerNavSegments).toContain('cfp');
    expect(caps.hideOrganizerNavSegments).not.toContain('sponsorship');
  });

  it('relabels organizer nav schedule → Agenda and tickets → RSVPs; hides cfp', () => {
    const nav = [...ORGANIZER_NAV];
    const filtered = filterOrganizerNavForEventType(nav, 'MEETUP');

    expect(filtered.map((n) => n.segment)).not.toContain('cfp');
    expect(filtered.map((n) => n.segment)).toContain('sponsorship');
    expect(filtered.find((n) => n.segment === 'schedule')?.name).toBe('Agenda');
    expect(filtered.find((n) => n.segment === 'tickets')?.name).toBe('RSVPs');
    // Other segments keep their original names.
    expect(filtered.find((n) => n.segment === 'overview')?.name).toBe(
      'Overview'
    );
  });

  it('hides tracks, cfp, and scholarships by default but keeps them in entries', () => {
    expect(isSectionVisibleByDefaultForEventType('tracks', 'MEETUP')).toBe(
      false
    );
    expect(isSectionVisibleByDefaultForEventType('cfp', 'MEETUP')).toBe(false);
    expect(
      isSectionVisibleByDefaultForEventType('scholarships', 'MEETUP')
    ).toBe(false);
    expect(isSectionVisibleByDefaultForEventType('schedule', 'MEETUP')).toBe(
      true
    );
    expect(isSectionVisibleByDefaultForEventType('tickets', 'MEETUP')).toBe(
      true
    );

    const entries = getDefaultSectionEntriesForEventType('MEETUP');
    expect(entries).toHaveLength(EVENT_TYPE_SECTION_KEYS.length);
    expect(new Set(entries.map((e) => e.key)).size).toBe(
      EVENT_TYPE_SECTION_KEYS.length
    );
    expect(entries.find((e) => e.key === 'cfp')).toEqual({
      key: 'cfp',
      visible: false,
    });
    expect(entries.find((e) => e.key === 'tracks')).toEqual({
      key: 'tracks',
      visible: false,
    });
    expect(entries.find((e) => e.key === 'scholarships')).toEqual({
      key: 'scholarships',
      visible: false,
    });

    for (const key of EVENT_TYPE_SECTION_KEYS) {
      const entry = entries.find((e) => e.key === key)!;
      expect(entry.visible).toBe(
        isSectionVisibleByDefaultForEventType(key, 'MEETUP')
      );
    }

    // Venue-adjacent detail leads: schedule before tickets for meetups.
    expect(entries.map((e) => e.key).slice(0, 5)).toEqual([
      'hero',
      'about',
      'schedule',
      'speakers',
      'tickets',
    ]);
  });
});
