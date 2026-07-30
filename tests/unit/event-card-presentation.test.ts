/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  eventCardHasReplays,
  eventCardLocationLabel,
  eventCardPrimaryActionLabel,
  eventCardTypeChipLabel,
} from '../../src/lib/event-card-presentation';
import { getEventTypeCapabilities, getEventTypeLabel } from '../../src/lib/event-type';

describe('eventCardTypeChipLabel (#831)', () => {
  it('uses getEventTypeLabel for known event types', () => {
    expect(eventCardTypeChipLabel('CONFERENCE')).toBe('Conference');
    expect(eventCardTypeChipLabel('MEETUP')).toBe('Meetup');
    expect(eventCardTypeChipLabel('WEBINAR')).toBe('Webinar');
    expect(eventCardTypeChipLabel('DINNER')).toBe('Dinner');
    expect(eventCardTypeChipLabel('VIRTUAL')).toBe('Virtual');
    expect(eventCardTypeChipLabel('COHORT')).toBe('Cohort');
    expect(eventCardTypeChipLabel('DESTINATION')).toBe('Destination');
  });

  it('matches getEventTypeLabel for null/unknown', () => {
    expect(eventCardTypeChipLabel(null)).toBe(getEventTypeLabel(null));
    expect(eventCardTypeChipLabel(undefined)).toBe(getEventTypeLabel(undefined));
    expect(eventCardTypeChipLabel('UNKNOWN_TYPE')).toBe(getEventTypeLabel('UNKNOWN_TYPE'));
  });

  it('ignores status when type chip is enabled (default)', () => {
    expect(eventCardTypeChipLabel('CONFERENCE', 'PUBLISHED')).toBe('Conference');
    expect(eventCardTypeChipLabel('MEETUP', 'COMPLETED')).toBe('Meetup');
  });

  it('falls back to status when useTypeChip is false', () => {
    expect(
      eventCardTypeChipLabel('CONFERENCE', 'PUBLISHED', { useTypeChip: false })
    ).toBe('PUBLISHED');
    expect(
      eventCardTypeChipLabel('CONFERENCE', null, { useTypeChip: false })
    ).toBe('Conference');
  });
});

describe('eventCardLocationLabel (#831)', () => {
  it('formats venue name, city, and state when present', () => {
    expect(
      eventCardLocationLabel({
        name: 'Moscone Center',
        city: 'San Francisco',
        state: 'CA',
      })
    ).toBe('Moscone Center, San Francisco, CA');
  });

  it('returns Online when venue is missing', () => {
    expect(eventCardLocationLabel(null)).toBe('Online');
    expect(eventCardLocationLabel(undefined)).toBe('Online');
  });

  it('returns Online when venue fields are blank', () => {
    expect(eventCardLocationLabel({ name: '', city: '  ', state: '' })).toBe('Online');
  });
});

describe('eventCardPrimaryActionLabel (#831)', () => {
  it('uses type-aware register CTA for upcoming CONFERENCE', () => {
    expect(
      eventCardPrimaryActionLabel({
        isPreplatformImport: false,
        isUpcoming: true,
        eventType: 'CONFERENCE',
      })
    ).toBe(getEventTypeCapabilities('CONFERENCE').registerCtaLabel);
    expect(
      eventCardPrimaryActionLabel({
        isPreplatformImport: false,
        isUpcoming: true,
        eventType: 'CONFERENCE',
      })
    ).toBe('Register');
  });

  it('uses RSVP for upcoming MEETUP', () => {
    expect(
      eventCardPrimaryActionLabel({
        isPreplatformImport: false,
        isUpcoming: true,
        eventType: 'MEETUP',
      })
    ).toBe('RSVP');
  });

  it('uses capabilities label for other upcoming types', () => {
    expect(
      eventCardPrimaryActionLabel({
        isPreplatformImport: false,
        isUpcoming: true,
        eventType: 'WEBINAR',
      })
    ).toBe(getEventTypeCapabilities('WEBINAR').registerCtaLabel);
    expect(
      eventCardPrimaryActionLabel({
        isPreplatformImport: false,
        isUpcoming: true,
        eventType: 'COHORT',
      })
    ).toBe(getEventTypeCapabilities('COHORT').registerCtaLabel);
  });

  it('returns View Recap for preplatform imports (even if upcoming)', () => {
    expect(
      eventCardPrimaryActionLabel({
        isPreplatformImport: true,
        isUpcoming: true,
        eventType: 'CONFERENCE',
      })
    ).toBe('View Recap');
    expect(
      eventCardPrimaryActionLabel({
        isPreplatformImport: true,
        isUpcoming: false,
        eventType: 'CONFERENCE',
      })
    ).toBe('View Recap');
  });

  it('returns View Event for past/archive cards', () => {
    expect(
      eventCardPrimaryActionLabel({
        isPreplatformImport: false,
        isUpcoming: false,
        eventType: 'CONFERENCE',
      })
    ).toBe('View Event');
    expect(
      eventCardPrimaryActionLabel({
        isPreplatformImport: false,
        isUpcoming: false,
        isPast: true,
        eventType: 'MEETUP',
      })
    ).toBe('View Event');
  });

  it('returns Watch replays for past cards with session recordings (#915)', () => {
    expect(
      eventCardPrimaryActionLabel({
        isPreplatformImport: false,
        isUpcoming: false,
        isPast: true,
        hasReplays: true,
        eventType: 'VIRTUAL',
      })
    ).toBe('Watch replays');
  });

  it('does not use Watch replays for upcoming cards even if hasReplays is set', () => {
    expect(
      eventCardPrimaryActionLabel({
        isPreplatformImport: false,
        isUpcoming: true,
        hasReplays: true,
        eventType: 'VIRTUAL',
      })
    ).toBe(getEventTypeCapabilities('VIRTUAL').registerCtaLabel);
  });
});

describe('eventCardHasReplays (#915)', () => {
  it('is true when replaySessionCount > 0', () => {
    expect(eventCardHasReplays({ replaySessionCount: 1 })).toBe(true);
    expect(eventCardHasReplays({ replaySessionCount: 3 })).toBe(true);
  });

  it('is false when count is missing or zero', () => {
    expect(eventCardHasReplays({ replaySessionCount: 0 })).toBe(false);
    expect(eventCardHasReplays({ replaySessionCount: null })).toBe(false);
    expect(eventCardHasReplays({})).toBe(false);
  });
});
