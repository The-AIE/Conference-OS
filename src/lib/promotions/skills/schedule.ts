/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ScheduleSuggestion } from './types';
import type { SkillEventContext } from './types';

function asDate(value: Date | string): Date {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function clampStart(start: Date, end: Date): Date {
  return start.getTime() > end.getTime() ? end : start;
}

function iso(d: Date): string {
  return d.toISOString();
}

function tz(event: SkillEventContext): string {
  return event.timezone?.trim() || 'UTC';
}

/**
 * Early-bird: open flight well before the event, close ~2–3 weeks out
 * (or sooner if the event is imminent).
 */
export function earlyBirdSchedule(event: SkillEventContext): ScheduleSuggestion {
  const start = asDate(event.startDate);
  const now = new Date();
  const flightStart = now.getTime() < start.getTime() ? now : addDays(start, -60);
  const flightEnd = clampStart(addDays(start, -14), addDays(start, -1));
  const mid = new Date(
    (flightStart.getTime() + flightEnd.getTime()) / 2
  );

  return {
    startAt: iso(flightStart),
    endAt: iso(flightEnd),
    timezone: tz(event),
    phases: [
      {
        name: 'Awareness',
        startAt: iso(flightStart),
        endAt: iso(mid),
        note: 'Broad interest + lookalikes; lead with savings.',
      },
      {
        name: 'Conversion',
        startAt: iso(mid),
        endAt: iso(flightEnd),
        note: 'Retarget engagers; emphasize price deadline.',
      },
    ],
    rationale:
      'Early-bird flights run from now until about two weeks before the event so urgency builds before the rate ends.',
  };
}

/** Speaker drops: short burst while the announcement is fresh. */
export function speakerAnnouncementSchedule(
  event: SkillEventContext
): ScheduleSuggestion {
  const start = asDate(event.startDate);
  const now = new Date();
  const flightStart = now;
  const preferredEnd = addDays(now, 14);
  const flightEnd =
    preferredEnd.getTime() > start.getTime()
      ? addDays(start, -1)
      : preferredEnd;

  return {
    startAt: iso(flightStart),
    endAt: iso(clampStart(flightEnd, addDays(start, -1))),
    timezone: tz(event),
    phases: [
      {
        name: 'Announcement burst',
        startAt: iso(flightStart),
        endAt: iso(clampStart(flightEnd, addDays(start, -1))),
        note: 'Push lineup news; drive to speakers / event home.',
      },
    ],
    rationale:
      'Speaker announcements work best as a 1–2 week burst while the news is still fresh.',
  };
}

/** Track spotlight: mid-funnel education in the weeks before the event. */
export function trackSpotlightSchedule(
  event: SkillEventContext
): ScheduleSuggestion {
  const start = asDate(event.startDate);
  const now = new Date();
  const flightStart = addDays(start, -28);
  const resolvedStart =
    flightStart.getTime() < now.getTime() ? now : flightStart;
  const flightEnd = addDays(start, -3);

  return {
    startAt: iso(resolvedStart),
    endAt: iso(clampStart(flightEnd, addDays(start, -1))),
    timezone: tz(event),
    phases: [
      {
        name: 'Track education',
        startAt: iso(resolvedStart),
        endAt: iso(clampStart(flightEnd, addDays(start, -1))),
        note: 'Interest + job-title targeting around the featured track.',
      },
    ],
    rationale:
      'Track spotlights run in the final month so undecided registrants can pick a path.',
  };
}

/** Sponsor thank-you: post-sale / event-week goodwill and social proof. */
export function sponsorThankYouSchedule(
  event: SkillEventContext
): ScheduleSuggestion {
  const start = asDate(event.startDate);
  const end = asDate(event.endDate);
  const now = new Date();
  const flightStart =
    now.getTime() < start.getTime() ? addDays(start, -7) : now;
  const flightEnd = addDays(end, 7);

  return {
    startAt: iso(flightStart.getTime() < now.getTime() ? now : flightStart),
    endAt: iso(flightEnd),
    timezone: tz(event),
    phases: [
      {
        name: 'Recognition',
        startAt: iso(flightStart.getTime() < now.getTime() ? now : flightStart),
        endAt: iso(flightEnd),
        note: 'Thank partners; soft CTA to event home or prospectus.',
      },
    ],
    rationale:
      'Sponsor thank-yous bookend the event week and the week after for social proof.',
  };
}

/** Last chance: final 7–10 days before doors open. */
export function lastChanceSchedule(event: SkillEventContext): ScheduleSuggestion {
  const start = asDate(event.startDate);
  const now = new Date();
  const flightStart = addDays(start, -10);
  const resolvedStart =
    flightStart.getTime() < now.getTime() ? now : flightStart;
  const flightEnd = addDays(start, -1);

  return {
    startAt: iso(resolvedStart),
    endAt: iso(clampStart(flightEnd, start)),
    timezone: tz(event),
    phases: [
      {
        name: 'Urgency',
        startAt: iso(resolvedStart),
        endAt: iso(clampStart(flightEnd, start)),
        note: 'High-frequency conversion; retarget site visitors.',
      },
    ],
    rationale:
      'Last-chance flights concentrate spend in the final 10 days before the event.',
  };
}
