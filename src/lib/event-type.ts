/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { EventFormat, EventType } from '@prisma/client';

/**
 * Public landing section keys (mirrors `EVENT_PAGE_SECTION_KEYS` in
 * event-page-config). Duplicated here so this module stays free of a circular
 * import with the page config resolver.
 */
export const EVENT_TYPE_SECTION_KEYS = [
  'hero',
  'about',
  'schedule',
  'speakers',
  'sponsors',
  'tickets',
  'cfp',
  'scholarships',
  'tracks',
  'sizzle',
  'keynotes',
  'reviews',
  'recap',
  'travel',
] as const;

export type EventTypeSectionKey = (typeof EVENT_TYPE_SECTION_KEYS)[number];

/**
 * Event type vs format (#117)
 *
 * - `eventType` = purpose/template (conference, dinner, cohort, …)
 * - `eventFormat` = delivery modality (IN_PERSON / VIRTUAL / HYBRID)
 *
 * They compose: a VIRTUAL type is still free to use any format, and a
 * CONFERENCE can be IN_PERSON or HYBRID. Type drives feature defaults and
 * light presentation; format drives venue/virtual plumbing.
 *
 * When `eventType === VIRTUAL`, treat virtual delivery as first-class: default
 * format on create is VIRTUAL, and virtual surfaces are preferred even if the
 * organizer leaves format as IN_PERSON (see `eventPrefersVirtual`).
 */

export const EVENT_TYPES = [
  'CONFERENCE',
  'WEBINAR',
  'MEETUP',
  'VIRTUAL',
  'DINNER',
  'COHORT',
  'DESTINATION',
] as const satisfies readonly EventType[];

export type EventTypeKey = (typeof EVENT_TYPES)[number];

export type EventTypeMeta = {
  value: EventTypeKey;
  label: string;
  /**
   * Short description of what this type is for (catalog / API consumers).
   * On-screen form help uses FieldHelp (`event-settings.eventType`) instead
   * of always-on copy under the picker (#723).
   */
  helpText: string;
  /** Public/organizer badge color classes (dark UI). */
  badgeClassName: string;
};

/**
 * Labels, help text, and badge styling for each EventType.
 * Single source of truth for organizer picker + list/public badges.
 */
export const EVENT_TYPE_META: Record<EventTypeKey, EventTypeMeta> = {
  CONFERENCE: {
    value: 'CONFERENCE',
    label: 'Conference',
    helpText:
      'Multi-session event with tracks, a call for speakers, sponsors, and a full schedule.',
    badgeClassName: 'bg-blue-900/80 text-blue-100',
  },
  WEBINAR: {
    value: 'WEBINAR',
    label: 'Webinar',
    helpText:
      'One online session with simple registration. No venue or tracks — one talk and a join link.',
    badgeClassName: 'bg-sky-900/80 text-sky-100',
  },
  MEETUP: {
    value: 'MEETUP',
    label: 'Meetup',
    helpText:
      'Community gathering at a venue. RSVP rather than full ticketing, and no call for speakers.',
    badgeClassName: 'bg-emerald-900/80 text-emerald-100',
  },
  VIRTUAL: {
    value: 'VIRTUAL',
    label: 'Virtual',
    helpText:
      'Online-first event. Prefer live sessions and stream links; a venue is optional.',
    badgeClassName: 'bg-violet-900/80 text-violet-100',
  },
  DINNER: {
    value: 'DINNER',
    label: 'Dinner',
    helpText:
      'Seated gathering with limited capacity RSVP. No multi-track agenda or expo floor.',
    badgeClassName: 'bg-amber-900/80 text-amber-100',
  },
  COHORT: {
    value: 'COHORT',
    label: 'Cohort',
    helpText:
      'Recurring group program (mastermind or coaching). Focus on enrollment and meeting dates over tracks.',
    badgeClassName: 'bg-teal-900/80 text-teal-100',
  },
  DESTINATION: {
    value: 'DESTINATION',
    label: 'Destination',
    helpText:
      'Location-based retreat or mastermind. Small group with travel and lodging context.',
    badgeClassName: 'bg-rose-900/80 text-rose-100',
  },
};

/** Ordered options for select pickers. */
export const EVENT_TYPE_OPTIONS: EventTypeMeta[] = EVENT_TYPES.map(
  (value) => EVENT_TYPE_META[value]
);

export function isEventType(value: unknown): value is EventTypeKey {
  return (
    typeof value === 'string' &&
    (EVENT_TYPES as readonly string[]).includes(value)
  );
}

export function normalizeEventType(
  type: string | null | undefined
): EventTypeKey {
  return type && isEventType(type) ? type : 'CONFERENCE';
}

/** Human label for an event type (falls back to a cleaned string). */
export function getEventTypeLabel(type: string | null | undefined): string {
  if (type && isEventType(type)) {
    return EVENT_TYPE_META[type].label;
  }
  if (!type) return EVENT_TYPE_META.CONFERENCE.label;
  return type
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Help text for the organizer type picker. */
export function getEventTypeHelpText(type: string | null | undefined): string {
  if (type && isEventType(type)) {
    return EVENT_TYPE_META[type].helpText;
  }
  return EVENT_TYPE_META.CONFERENCE.helpText;
}

/** Badge classes for dark organizer UI (and reusable public dark hero chips). */
export function getEventTypeBadgeClassName(
  type: string | null | undefined
): string {
  if (type && isEventType(type)) {
    return EVENT_TYPE_META[type].badgeClassName;
  }
  return EVENT_TYPE_META.CONFERENCE.badgeClassName;
}

/**
 * Capability + presentation defaults driven by eventType (#117).
 * Pure data — no I/O. Used by public page section defaults, public CTAs,
 * and organizer nav filtering/terminology.
 */
export type EventTypeCapabilities = {
  /** Public landing: show multi-track section when tracks have data. */
  showTracksSection: boolean;
  /** Public/organizer: sponsor/expo-oriented surfaces when present. */
  showSponsors: boolean;
  /** Public hero + section: CFP when cfpOpen (and data). */
  showCfp: boolean;
  /** Public hero secondary CTA to schedule. */
  showScheduleCta: boolean;
  /** Destination retreats: put venue/travel card first / more prominent. */
  emphasizeVenue: boolean;
  /** Prefer virtual plumbing (aligns with eventFormat VIRTUAL). */
  preferVirtual: boolean;
  /**
   * Suggested EventFormat when creating/changing to this type.
   * null = leave format alone.
   */
  suggestedEventFormat: EventFormat | null;
  /** Organizer sidebar segments to hide for this type (e.g. 'cfp'). */
  hideOrganizerNavSegments: readonly string[];
  /** Organizer sidebar label overrides by segment (e.g. schedule → Meetings). */
  organizerNavLabels: Readonly<Partial<Record<string, string>>>;
  /** Public page section visibility defaults when EventPageConfig.sections is null. */
  defaultSectionVisibility: Readonly<Record<EventTypeSectionKey, boolean>>;
  /** Ordered section keys for type defaults (same set as DEFAULT_SECTION_ORDER, reordered). */
  defaultSectionOrder: readonly EventTypeSectionKey[];
  /** Terminology */
  tracksSectionTitle: string;
  scheduleSectionTitle: string;
  scheduleCtaLabel: string;
  registerCtaLabel: string;
  ticketsSectionTitle: string;
  ticketsSectionBody: string;
};

/** Conference baseline — multi-track, CFP, sponsors, full schedule. */
const CONFERENCE_SECTION_VISIBILITY: Record<EventTypeSectionKey, boolean> = {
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
  travel: true,
};

const CONFERENCE_SECTION_ORDER: readonly EventTypeSectionKey[] = [
  ...EVENT_TYPE_SECTION_KEYS,
];

function buildCapabilities(
  overrides: Partial<EventTypeCapabilities> &
    Pick<
      EventTypeCapabilities,
      | 'showTracksSection'
      | 'showSponsors'
      | 'showCfp'
      | 'emphasizeVenue'
      | 'preferVirtual'
      | 'tracksSectionTitle'
      | 'scheduleSectionTitle'
      | 'scheduleCtaLabel'
      | 'registerCtaLabel'
      | 'ticketsSectionTitle'
      | 'ticketsSectionBody'
    >
): EventTypeCapabilities {
  const visibility: Record<EventTypeSectionKey, boolean> = {
    ...CONFERENCE_SECTION_VISIBILITY,
    ...(overrides.defaultSectionVisibility ?? {}),
  };
  // Keep section flags consistent with feature gates so defaults never show a
  // section the type itself hides.
  if (!overrides.showTracksSection) visibility.tracks = false;
  if (!overrides.showSponsors) visibility.sponsors = false;
  if (!overrides.showCfp) visibility.cfp = false;

  return {
    showScheduleCta: true,
    suggestedEventFormat: null,
    hideOrganizerNavSegments: [],
    organizerNavLabels: {},
    defaultSectionOrder: CONFERENCE_SECTION_ORDER,
    ...overrides,
    // Always apply the reconciled visibility last (overrides may only set a subset).
    defaultSectionVisibility: visibility,
  };
}

const CAPABILITIES: Record<EventTypeKey, EventTypeCapabilities> = {
  CONFERENCE: buildCapabilities({
    showTracksSection: true,
    showSponsors: true,
    showCfp: true,
    emphasizeVenue: false,
    preferVirtual: false,
    tracksSectionTitle: 'Conference Tracks',
    scheduleSectionTitle: 'Featured Sessions',
    scheduleCtaLabel: 'View Schedule',
    registerCtaLabel: 'Register',
    ticketsSectionTitle: 'Tickets',
    ticketsSectionBody: 'Secure your seat — registration is open now.',
  }),
  WEBINAR: buildCapabilities({
    showTracksSection: false,
    showSponsors: true,
    showCfp: false,
    // One session, so there is no schedule to link out to.
    showScheduleCta: false,
    emphasizeVenue: false,
    preferVirtual: true,
    suggestedEventFormat: 'VIRTUAL',
    tracksSectionTitle: 'Tracks',
    scheduleSectionTitle: "What we'll cover",
    scheduleCtaLabel: 'View details',
    registerCtaLabel: 'Save your seat',
    ticketsSectionTitle: 'Registration',
    ticketsSectionBody:
      "Free to attend — register and we'll email you the link.",
    hideOrganizerNavSegments: ['cfp'],
    organizerNavLabels: {
      schedule: 'Run of show',
      tickets: 'Registrations',
    },
    defaultSectionVisibility: {
      hero: true,
      about: true,
      schedule: true,
      speakers: true,
      sponsors: true,
      tickets: true,
      cfp: false,
      scholarships: false,
      tracks: false,
      sizzle: true,
      keynotes: true,
      reviews: true,
      recap: true,
      travel: false,
    },
    // Registration first: the whole page exists to get the seat booked.
    defaultSectionOrder: [
      'hero',
      'about',
      'tickets',
      'speakers',
      'schedule',
      'sponsors',
      'sizzle',
      'keynotes',
      'reviews',
      'recap',
      'cfp',
      'scholarships',
      'tracks',
    ],
  }),
  MEETUP: buildCapabilities({
    showTracksSection: false,
    showSponsors: true,
    showCfp: false,
    emphasizeVenue: true,
    preferVirtual: false,
    tracksSectionTitle: 'Tracks',
    scheduleSectionTitle: 'Agenda',
    scheduleCtaLabel: 'View agenda',
    registerCtaLabel: 'RSVP',
    ticketsSectionTitle: 'RSVP',
    ticketsSectionBody:
      'Free to attend — RSVP so we can plan the space.',
    hideOrganizerNavSegments: ['cfp'],
    organizerNavLabels: {
      schedule: 'Agenda',
      tickets: 'RSVPs',
    },
    defaultSectionVisibility: {
      hero: true,
      about: true,
      schedule: true,
      speakers: true,
      sponsors: true,
      tickets: true,
      cfp: false,
      scholarships: false,
      tracks: false,
      sizzle: true,
      keynotes: true,
      reviews: true,
      recap: true,
      travel: true,
    },
    // Where and when carry a meetup, so venue-adjacent detail leads.
    defaultSectionOrder: [
      'hero',
      'about',
      'schedule',
      'speakers',
      'tickets',
      'sponsors',
      'sizzle',
      'keynotes',
      'reviews',
      'recap',
      'cfp',
      'scholarships',
      'tracks',
    ],
  }),
  VIRTUAL: buildCapabilities({
    showTracksSection: true,
    showSponsors: true,
    showCfp: true,
    emphasizeVenue: false,
    preferVirtual: true,
    suggestedEventFormat: 'VIRTUAL',
    tracksSectionTitle: 'Tracks',
    scheduleSectionTitle: 'Featured Sessions',
    scheduleCtaLabel: 'View Schedule',
    registerCtaLabel: 'Register',
    ticketsSectionTitle: 'Tickets',
    ticketsSectionBody: 'Secure your seat — registration is open now.',
    // Virtual stays first-class: keep Virtual organizer tab (never hide).
    hideOrganizerNavSegments: [],
    defaultSectionOrder: [
      'hero',
      'about',
      'schedule',
      'speakers',
      'tickets',
      'cfp',
      'sponsors',
      'scholarships',
      'tracks',
      'sizzle',
      'keynotes',
      'reviews',
      'recap',
    ],
  }),
  DINNER: buildCapabilities({
    showTracksSection: false,
    showSponsors: false,
    showCfp: false,
    showScheduleCta: false,
    emphasizeVenue: true,
    preferVirtual: false,
    tracksSectionTitle: 'Tracks',
    scheduleSectionTitle: 'Evening details',
    scheduleCtaLabel: 'Event details',
    registerCtaLabel: 'RSVP',
    ticketsSectionTitle: 'RSVP',
    ticketsSectionBody:
      'Reserve your seat — capacity is limited for this seated dinner.',
    hideOrganizerNavSegments: ['cfp', 'sponsorship'],
    organizerNavLabels: {
      schedule: 'Dinner plan',
      tickets: 'RSVPs',
    },
    defaultSectionVisibility: {
      hero: true,
      about: true,
      schedule: true,
      speakers: false,
      sponsors: false,
      tickets: true,
      cfp: false,
      scholarships: false,
      tracks: false,
      sizzle: true,
      keynotes: false,
      reviews: true,
      recap: true,
      travel: true,
    },
    defaultSectionOrder: [
      'hero',
      'about',
      'tickets',
      'schedule',
      'speakers',
      'sponsors',
      'cfp',
      'scholarships',
      'tracks',
      'sizzle',
      'keynotes',
      'reviews',
      'recap',
    ],
  }),
  COHORT: buildCapabilities({
    showTracksSection: false,
    showSponsors: false,
    showCfp: false,
    emphasizeVenue: false,
    preferVirtual: false,
    tracksSectionTitle: 'Tracks',
    scheduleSectionTitle: 'Upcoming meetings',
    scheduleCtaLabel: 'View meetings',
    registerCtaLabel: 'Enroll',
    ticketsSectionTitle: 'Enrollment',
    ticketsSectionBody:
      'Join this cohort — enrollment is open for the next group.',
    hideOrganizerNavSegments: ['cfp', 'sponsorship'],
    organizerNavLabels: {
      schedule: 'Meetings',
      tickets: 'Enrollment',
    },
    defaultSectionVisibility: {
      hero: true,
      about: true,
      schedule: true,
      speakers: false,
      sponsors: false,
      tickets: true,
      cfp: false,
      scholarships: false,
      tracks: false,
      sizzle: true,
      keynotes: false,
      reviews: true,
      recap: true,
      travel: true,
    },
    defaultSectionOrder: [
      'hero',
      'about',
      'schedule',
      'tickets',
      'speakers',
      'sponsors',
      'cfp',
      'scholarships',
      'tracks',
      'sizzle',
      'keynotes',
      'reviews',
      'recap',
    ],
  }),
  DESTINATION: buildCapabilities({
    showTracksSection: true,
    showSponsors: false,
    showCfp: false,
    emphasizeVenue: true,
    preferVirtual: false,
    tracksSectionTitle: 'Program Tracks',
    scheduleSectionTitle: 'Program schedule',
    scheduleCtaLabel: 'View program',
    registerCtaLabel: 'Register',
    ticketsSectionTitle: 'Tickets',
    ticketsSectionBody:
      'Join us on location — registration is open for this retreat.',
    hideOrganizerNavSegments: ['cfp'],
    organizerNavLabels: {},
    defaultSectionVisibility: {
      hero: true,
      about: true,
      schedule: true,
      speakers: true,
      sponsors: false,
      tickets: true,
      cfp: false,
      scholarships: true,
      tracks: true,
      sizzle: true,
      keynotes: true,
      reviews: true,
      recap: true,
      travel: true,
    },
    // Venue is surfaced via emphasizeVenue on the public page. #9: hotel
    // blocks + transit info now have a real home (Travel section) — a
    // destination retreat is exactly the type that needs it most, so it
    // leads right after the venue-forward hero/about block.
    defaultSectionOrder: [
      'hero',
      'about',
      'travel',
      'schedule',
      'speakers',
      'tickets',
      'tracks',
      'scholarships',
      'sponsors',
      'cfp',
      'sizzle',
      'keynotes',
      'reviews',
      'recap',
    ],
  }),
};

export function getEventTypeCapabilities(
  type: string | null | undefined
): EventTypeCapabilities {
  return CAPABILITIES[normalizeEventType(type)];
}

/**
 * Lightweight presentation defaults (subset of capabilities).
 * Kept for existing call sites; prefer getEventTypeCapabilities for new code.
 */
export type EventTypePresentation = {
  showTracksSection: boolean;
  showExpoOrBoothSurfaces: boolean;
  tracksSectionTitle: string;
};

export function getEventTypePresentation(
  type: string | null | undefined
): EventTypePresentation {
  const caps = getEventTypeCapabilities(type);
  return {
    showTracksSection: caps.showTracksSection,
    showExpoOrBoothSurfaces: caps.showSponsors,
    tracksSectionTitle: caps.tracksSectionTitle,
  };
}

/**
 * Whether the event should prefer virtual delivery surfaces.
 * Driven by eventType=VIRTUAL first, then eventFormat VIRTUAL/HYBRID.
 */
export function eventPrefersVirtual(input: {
  eventType?: string | null;
  eventFormat?: string | null;
}): boolean {
  const caps = getEventTypeCapabilities(input.eventType);
  if (caps.preferVirtual) return true;
  const format = input.eventFormat;
  return format === 'VIRTUAL' || format === 'HYBRID';
}

/**
 * Suggested delivery format when creating an event of this type.
 * VIRTUAL type → VIRTUAL format; others leave the organizer choice.
 */
export function getSuggestedEventFormat(
  type: string | null | undefined
): EventFormat | null {
  return getEventTypeCapabilities(type).suggestedEventFormat;
}

/**
 * Filter + relabel organizer nav registrations by event type.
 * Pure helper so layout/shell and tests share one definition.
 */
export function filterOrganizerNavForEventType<
  T extends { segment: string; name: string },
>(registrations: readonly T[], type: string | null | undefined): T[] {
  const caps = getEventTypeCapabilities(type);
  const hide = new Set(caps.hideOrganizerNavSegments);
  return registrations
    .filter((reg) => !hide.has(reg.segment))
    .map((reg) => {
      const label = caps.organizerNavLabels[reg.segment];
      if (!label || label === reg.name) return reg;
      return { ...reg, name: label };
    });
}

/**
 * Default public-page section entries for an event type (order + visibility).
 * Used when EventPageConfig.sections is null and for the organizer "Reset"
 * control.
 */
export function getDefaultSectionEntriesForEventType(
  type: string | null | undefined
): { key: EventTypeSectionKey; visible: boolean }[] {
  const caps = getEventTypeCapabilities(type);
  const seen = new Set<EventTypeSectionKey>();
  const ordered: { key: EventTypeSectionKey; visible: boolean }[] = [];

  for (const key of caps.defaultSectionOrder) {
    if (seen.has(key)) continue;
    seen.add(key);
    ordered.push({
      key,
      visible: caps.defaultSectionVisibility[key] !== false,
    });
  }

  // Safety: never drop a known section key.
  for (const key of EVENT_TYPE_SECTION_KEYS) {
    if (seen.has(key)) continue;
    ordered.push({
      key,
      visible: caps.defaultSectionVisibility[key] !== false,
    });
  }

  return ordered;
}

/**
 * Whether a public page section should be offered by default for this type.
 * Explicit organizer config still wins when sections JSON is saved.
 */
export function isSectionVisibleByDefaultForEventType(
  section: EventTypeSectionKey,
  type: string | null | undefined
): boolean {
  return getEventTypeCapabilities(type).defaultSectionVisibility[section] !== false;
}
