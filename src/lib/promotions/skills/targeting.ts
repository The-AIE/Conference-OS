/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ChannelHint } from '../types';
import type { SkillEventContext, TargetingSuggestion } from './types';

const DEFAULT_INTERESTS = [
  'Artificial intelligence',
  'Machine learning',
  'Enterprise software',
  'Business technology',
];

function geoFromEvent(event: SkillEventContext): string[] | undefined {
  const parts = [event.venueCity, event.venueState].filter(Boolean) as string[];
  if (parts.length === 0) return undefined;
  const joined = parts.join(', ');
  return [joined, ...(event.venueState ? [event.venueState] : [])];
}

function base(
  channelHint: ChannelHint,
  audienceSummary: string,
  interests: string[],
  event: SkillEventContext,
  notes?: string
): TargetingSuggestion {
  return {
    channelHint,
    audienceSummary,
    interests: interests.length > 0 ? interests : DEFAULT_INTERESTS,
    geo: geoFromEvent(event),
    ageRange: { min: 25, max: 54 },
    exclusions: ['Current registrants (suppression list when available)'],
    notes,
  };
}

export function earlyBirdTargeting(
  event: SkillEventContext
): TargetingSuggestion {
  return base(
    'meta',
    `Prospective attendees for ${event.name} considering an early ticket`,
    [
      ...DEFAULT_INTERESTS,
      'Technology conferences',
      'Professional development',
    ],
    event,
    'Broad interest + lookalikes of past attendees; exclude existing registrants.'
  );
}

export function speakerAnnouncementTargeting(
  event: SkillEventContext
): TargetingSuggestion {
  const speakerNames = (event.speakers ?? [])
    .map((s) => s.name)
    .filter(Boolean)
    .slice(0, 5);
  const interests = [
    ...DEFAULT_INTERESTS,
    'Thought leadership',
    ...(speakerNames.length > 0
      ? speakerNames.map((n) => `Followers / affinity: ${n}`)
      : []),
  ];
  return base(
    'linkedin',
    `Practitioners who follow or care about speakers at ${event.name}`,
    interests,
    event,
    'Job titles: product, engineering, ops, AI/ML. LinkedIn first for professional affinity.'
  );
}

export function trackSpotlightTargeting(
  event: SkillEventContext
): TargetingSuggestion {
  const trackNames = (event.tracks ?? []).map((t) => t.name).filter(Boolean);
  const interests = [
    ...DEFAULT_INTERESTS,
    ...trackNames.map((n) => `Track interest: ${n}`),
  ];
  return base(
    'meta',
    trackNames.length > 0
      ? `People interested in ${trackNames.slice(0, 3).join(', ')} at ${event.name}`
      : `People exploring session tracks at ${event.name}`,
    interests,
    event,
    'Layer interest keywords from track names; retarget schedule page viewers.'
  );
}

export function sponsorThankYouTargeting(
  event: SkillEventContext
): TargetingSuggestion {
  const sponsorNames = (event.sponsors ?? [])
    .map((s) => s.companyName)
    .filter(Boolean)
    .slice(0, 6);
  return base(
    'linkedin',
    `Attendees, partners, and industry peers of sponsors at ${event.name}`,
    [
      ...DEFAULT_INTERESTS,
      'Corporate sponsorship',
      'B2B partnerships',
      ...sponsorNames.map((n) => `Partner affinity: ${n}`),
    ],
    event,
    'Warm audiences + partner employee targeting where platform policy allows.'
  );
}

export function lastChanceTargeting(
  event: SkillEventContext
): TargetingSuggestion {
  return base(
    'meta',
    `High-intent prospects who have not yet registered for ${event.name}`,
    [
      ...DEFAULT_INTERESTS,
      'Event tickets',
      'Conference registration',
    ],
    event,
    'Retarget site visitors and video engagers; suppress confirmed registrants.'
  );
}
