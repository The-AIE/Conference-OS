/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { EventType } from '@prisma/client';

/**
 * Event type vs format (#117)
 *
 * - `eventType` = purpose/template (conference, dinner, cohort, …)
 * - `eventFormat` = delivery modality (IN_PERSON / VIRTUAL / HYBRID)
 *
 * They compose: a VIRTUAL type is still free to use any format, and a
 * CONFERENCE can be IN_PERSON or HYBRID. Type drives feature defaults and
 * light presentation; format drives venue/virtual plumbing.
 */

export const EVENT_TYPES = [
  'CONFERENCE',
  'VIRTUAL',
  'DINNER',
  'COHORT',
  'DESTINATION',
] as const satisfies readonly EventType[];

export type EventTypeKey = (typeof EVENT_TYPES)[number];

export type EventTypeMeta = {
  value: EventTypeKey;
  label: string;
  /** Short help shown under the organizer type picker. */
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
      'Multi-session event with tracks, CFP, sponsors, and a full schedule.',
    badgeClassName: 'bg-blue-900/80 text-blue-100',
  },
  VIRTUAL: {
    value: 'VIRTUAL',
    label: 'Virtual',
    helpText:
      'Online-first event. Prefer virtual sessions and stream links; venue is optional.',
    badgeClassName: 'bg-violet-900/80 text-violet-100',
  },
  DINNER: {
    value: 'DINNER',
    label: 'Dinner',
    helpText:
      'Single seated gathering with capacity-focused RSVP. No multi-track agenda or expo floor.',
    badgeClassName: 'bg-amber-900/80 text-amber-100',
  },
  COHORT: {
    value: 'COHORT',
    label: 'Cohort',
    helpText:
      'Recurring group program (mastermind/coaching). Emphasize enrollment and meeting schedule over tracks/expo.',
    badgeClassName: 'bg-teal-900/80 text-teal-100',
  },
  DESTINATION: {
    value: 'DESTINATION',
    label: 'Destination',
    helpText:
      'Location-based retreat or mastermind. Small group with travel/lodging context.',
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

/** Human label for an event type (falls back to a cleaned string). */
export function getEventTypeLabel(type: string | null | undefined): string {
  if (type && isEventType(type)) {
    return EVENT_TYPE_META[type].label;
  }
  if (!type) return EVENT_TYPE_META.CONFERENCE.label;
  return type.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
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
 * Lightweight presentation defaults driven by type.
 * Intentionally cheap — full per-type flows are a follow-up to #117.
 */
export type EventTypePresentation = {
  /** Show multi-track sections on the public event page. */
  showTracksSection: boolean;
  /** Show sponsor/expo-oriented public surfaces when present. */
  showExpoOrBoothSurfaces: boolean;
  /** Prefer schedule language over "Conference Tracks". */
  tracksSectionTitle: string;
};

const DEFAULT_PRESENTATION: EventTypePresentation = {
  showTracksSection: true,
  showExpoOrBoothSurfaces: true,
  tracksSectionTitle: 'Conference Tracks',
};

export function getEventTypePresentation(
  type: string | null | undefined
): EventTypePresentation {
  const key: EventTypeKey = isEventType(type) ? type : 'CONFERENCE';

  switch (key) {
    case 'DINNER':
      return {
        showTracksSection: false,
        showExpoOrBoothSurfaces: false,
        tracksSectionTitle: 'Tracks',
      };
    case 'COHORT':
      return {
        showTracksSection: false,
        showExpoOrBoothSurfaces: false,
        tracksSectionTitle: 'Tracks',
      };
    case 'DESTINATION':
      return {
        showTracksSection: true,
        showExpoOrBoothSurfaces: false,
        tracksSectionTitle: 'Program Tracks',
      };
    case 'VIRTUAL':
      return {
        showTracksSection: true,
        showExpoOrBoothSurfaces: true,
        tracksSectionTitle: 'Tracks',
      };
    case 'CONFERENCE':
    default:
      return DEFAULT_PRESENTATION;
  }
}
