/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { EventType } from '@prisma/client';
import {
  EVENT_TYPES,
  EVENT_TYPE_META,
  EVENT_TYPE_OPTIONS,
  getEventTypeBadgeClassName,
  getEventTypeHelpText,
  getEventTypeLabel,
  getEventTypePresentation,
  isEventType,
} from '../../src/lib/event-type';

describe('event-type helpers (#117)', () => {
  it('covers every Prisma EventType with label + help text', () => {
    const prismaValues = Object.values(EventType);
    expect(EVENT_TYPES).toEqual(
      expect.arrayContaining(prismaValues as string[])
    );
    expect(EVENT_TYPES).toHaveLength(prismaValues.length);

    for (const value of EVENT_TYPES) {
      expect(EVENT_TYPE_META[value].value).toBe(value);
      expect(EVENT_TYPE_META[value].label.length).toBeGreaterThan(0);
      expect(EVENT_TYPE_META[value].helpText.length).toBeGreaterThan(20);
      expect(EVENT_TYPE_META[value].badgeClassName).toMatch(/bg-/);
    }

    expect(EVENT_TYPE_OPTIONS.map((o) => o.value)).toEqual([...EVENT_TYPES]);
  });

  it('maps types to human labels', () => {
    expect(getEventTypeLabel('CONFERENCE')).toBe('Conference');
    expect(getEventTypeLabel('VIRTUAL')).toBe('Virtual');
    expect(getEventTypeLabel('DINNER')).toBe('Dinner');
    expect(getEventTypeLabel('COHORT')).toBe('Cohort');
    expect(getEventTypeLabel('DESTINATION')).toBe('Destination');
    expect(getEventTypeLabel(null)).toBe('Conference');
    expect(getEventTypeLabel(undefined)).toBe('Conference');
    expect(getEventTypeLabel('UNKNOWN_TYPE')).toBe('Unknown Type');
  });

  it('returns help text and badge classes per type', () => {
    expect(getEventTypeHelpText('DINNER')).toMatch(/seated/i);
    expect(getEventTypeHelpText('COHORT')).toMatch(/enrollment|mastermind/i);
    expect(getEventTypeHelpText(null)).toBe(
      EVENT_TYPE_META.CONFERENCE.helpText
    );
    expect(getEventTypeBadgeClassName('VIRTUAL')).toBe(
      EVENT_TYPE_META.VIRTUAL.badgeClassName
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
    expect(isEventType('')).toBe(false);
    expect(isEventType('conference')).toBe(false);
    expect(isEventType(null)).toBe(false);
  });
});
