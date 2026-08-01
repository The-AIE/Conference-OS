/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildAttendeeBrief,
  buildMorningBriefEmailBodies,
  buildMorningBriefPushPayload,
  buildMorningBriefSmsBody,
  buildMorningBriefSubject,
  buildOrganizerBrief,
  buildSpeakerBrief,
  buildSponsorBrief,
  DEFAULT_MORNING_BRIEF_LOCAL_HOUR,
  isEventDayForBrief,
  isInQuietHours,
  localDayKey,
  localHour,
  morningBriefIdempotencyKey,
  pickPrimaryRole,
  resolveMorningBriefLocalHour,
  shouldSendMorningBriefNow,
} from '../../src/lib/morning-brief';

const TZ = 'America/New_York';

describe('localDayKey / localHour', () => {
  it('computes a stable day key in the event timezone', () => {
    // 2026-09-12 02:00 UTC = Sep 11 22:00 in New York (EDT, UTC-4)
    const key = localDayKey('2026-09-12T02:00:00.000Z', TZ);
    expect(key).toBe('2026-09-11');
  });

  it('returns local hour', () => {
    // 12:00 UTC in summer EDT = 08:00
    const hour = localHour('2026-07-15T12:00:00.000Z', TZ);
    expect(hour).toBe(8);
  });
});

describe('quiet hours + morning send window', () => {
  it('treats late evening as quiet hours', () => {
    // 02:00 UTC = 22:00 EDT previous evening
    expect(isInQuietHours('2026-07-16T02:00:00.000Z', TZ)).toBe(true);
  });

  it('is not quiet at midday', () => {
    expect(isInQuietHours('2026-07-15T16:00:00.000Z', TZ)).toBe(false);
  });

  it('resolveMorningBriefLocalHour defaults and clamps', () => {
    expect(resolveMorningBriefLocalHour(undefined)).toBe(
      DEFAULT_MORNING_BRIEF_LOCAL_HOUR
    );
    expect(resolveMorningBriefLocalHour('9')).toBe(9);
    expect(resolveMorningBriefLocalHour('nope')).toBe(7);
    expect(resolveMorningBriefLocalHour('25')).toBe(7);
  });

  it('shouldSendMorningBriefNow only at target local hour outside quiet', () => {
    // 11:00 UTC = 07:00 EDT
    const morning = '2026-07-15T11:00:00.000Z';
    expect(shouldSendMorningBriefNow(morning, TZ, 7)).toBe(true);
    expect(shouldSendMorningBriefNow(morning, TZ, 8)).toBe(false);
    // 03:00 UTC = 23:00 EDT — quiet
    expect(shouldSendMorningBriefNow('2026-07-16T03:00:00.000Z', TZ, 23)).toBe(
      false
    );
  });
});

describe('isEventDayForBrief', () => {
  it('includes start and end days inclusive', () => {
    const start = '2026-09-10T12:00:00.000Z';
    const end = '2026-09-12T22:00:00.000Z';
    expect(
      isEventDayForBrief('2026-09-11T15:00:00.000Z', start, end, 'UTC')
    ).toBe(true);
    expect(
      isEventDayForBrief('2026-09-09T15:00:00.000Z', start, end, 'UTC')
    ).toBe(false);
    expect(
      isEventDayForBrief('2026-09-13T15:00:00.000Z', start, end, 'UTC')
    ).toBe(false);
  });
});

describe('pickPrimaryRole', () => {
  it('prefers organizer over attendee', () => {
    expect(pickPrimaryRole(['attendee', 'organizer'])).toBe('organizer');
  });

  it('falls back to attendee', () => {
    expect(pickPrimaryRole([])).toBe('attendee');
  });
});

describe('buildAttendeeBrief', () => {
  it('lists agenda sessions and next up', () => {
    const brief = buildAttendeeBrief({
      recipientName: 'Ada',
      eventName: 'All Things AI',
      eventSlug: 'atai',
      eventId: 'evt1',
      timezone: TZ,
      dayKey: '2026-09-12',
      dayLabel: 'Saturday, September 12',
      sessions: [
        {
          title: 'Keynote',
          startTime: '2026-09-12T14:00:00.000Z',
          endTime: '2026-09-12T15:00:00.000Z',
          roomName: 'Main Hall',
        },
        {
          title: 'Workshop',
          startTime: '2026-09-12T16:00:00.000Z',
          endTime: '2026-09-12T17:30:00.000Z',
          roomName: null,
        },
      ],
      highlights: [
        {
          title: 'Closing',
          startTime: '2026-09-12T20:00:00.000Z',
          endTime: '2026-09-12T21:00:00.000Z',
          roomName: 'Main Hall',
        },
      ],
    });

    expect(brief.role).toBe('attendee');
    expect(brief.headline).toContain('Ada');
    expect(brief.sections.find((s) => s.id === 'agenda')?.lines.length).toBe(2);
    expect(brief.sections.find((s) => s.id === 'next')?.lines[0]).toContain(
      'Keynote'
    );
    expect(brief.sections.find((s) => s.id === 'highlights')?.lines[0]).toContain(
      'Closing'
    );
    expect(brief.deepLinkPath).toBe('/events/atai/me');
  });

  it('handles empty agenda', () => {
    const brief = buildAttendeeBrief({
      recipientName: 'Ada',
      eventName: 'All Things AI',
      eventSlug: 'atai',
      eventId: 'evt1',
      timezone: TZ,
      dayKey: '2026-09-12',
      dayLabel: 'Saturday, September 12',
      sessions: [],
    });
    expect(brief.sections[0]?.lines[0]).toMatch(/No reserved sessions/i);
  });
});

describe('buildSpeakerBrief / sponsor / organizer', () => {
  it('includes AV note for speakers', () => {
    const brief = buildSpeakerBrief({
      recipientName: 'Sam',
      eventName: 'Conf',
      eventSlug: 'conf',
      eventId: 'e1',
      timezone: 'UTC',
      dayKey: '2026-01-01',
      dayLabel: 'Thursday, January 1',
      sessions: [
        {
          title: 'My Talk',
          startTime: '2026-01-01T15:00:00.000Z',
          endTime: '2026-01-01T15:45:00.000Z',
          roomName: 'A',
          avNeeds: 'HDMI + lav',
        },
      ],
    });
    expect(brief.sections[0]?.lines[0]).toContain('HDMI');
    expect(brief.deepLinkPath).toBe('/speaker');
  });

  it('surfaces booth and open benefits for sponsors', () => {
    const brief = buildSponsorBrief({
      recipientName: 'Pat',
      eventName: 'Conf',
      eventSlug: 'conf',
      eventId: 'e1',
      timezone: 'UTC',
      dayKey: '2026-01-01',
      dayLabel: 'Thursday, January 1',
      companyName: 'Acme',
      boothNumber: '12',
      boothLocation: 'Hall B',
      incompleteBenefits: ['Logo on website', 'Lead scanner'],
      eventSponsorId: 'es1',
    });
    expect(brief.sections.find((s) => s.id === 'booth')?.lines.join(' ')).toMatch(
      /Booth 12/
    );
    expect(
      brief.sections.find((s) => s.id === 'deliverables')?.lines
    ).toContain('Logo on website');
    expect(brief.deepLinkPath).toBe('/sponsor/es1');
  });

  it('summarizes headcount for organizers', () => {
    const brief = buildOrganizerBrief({
      recipientName: 'Org',
      eventName: 'Conf',
      eventSlug: 'conf',
      eventId: 'e1',
      timezone: 'UTC',
      dayKey: '2026-01-01',
      dayLabel: 'Thursday, January 1',
      registeredCount: 100,
      checkedInCount: 40,
      sessionCountToday: 12,
      openBugReportCount: 2,
      draftBroadcastCount: 1,
    });
    expect(brief.sections[0]?.lines[0]).toContain('40 of 100');
    expect(brief.sections[0]?.lines[0]).toContain('40%');
  });
});

describe('email / SMS builders', () => {
  const brief = buildAttendeeBrief({
    recipientName: 'Ada',
    eventName: 'All Things AI',
    eventSlug: 'atai',
    eventId: 'evt1',
    timezone: 'UTC',
    dayKey: '2026-09-12',
    dayLabel: 'Saturday, September 12',
    sessions: [
      {
        title: 'Keynote',
        startTime: '2026-09-12T14:00:00.000Z',
        endTime: '2026-09-12T15:00:00.000Z',
        roomName: 'Main',
      },
    ],
  });

  it('builds a subject with event and day', () => {
    expect(buildMorningBriefSubject(brief)).toContain('All Things AI');
    expect(buildMorningBriefSubject(brief)).toContain('September 12');
  });

  it('builds html + text email bodies', () => {
    const { html, text } = buildMorningBriefEmailBodies(
      brief,
      'https://example.com'
    );
    expect(text).toContain('Keynote');
    expect(text).toContain('https://example.com/events/atai/me');
    expect(html).toContain('Keynote');
    expect(html).toContain('href="https://example.com/events/atai/me"');
  });

  it('builds a short SMS body', () => {
    const sms = buildMorningBriefSmsBody(brief, 'https://example.com');
    expect(sms).toContain('morning brief');
    expect(sms).toContain('https://example.com/events/atai/me');
    expect(sms.length).toBeLessThanOrEqual(480);
  });

  it('builds stable idempotency keys', () => {
    expect(
      morningBriefIdempotencyKey({
        eventId: 'e1',
        email: 'Ada@Example.COM',
        dayKey: '2026-09-12',
        role: 'attendee',
        channel: 'email',
      })
    ).toBe('morning-brief-email-e1-ada@example.com-2026-09-12-attendee');
  });

  it('builds a web-push payload with title, headline, deep link, and a stable tag', () => {
    const push = buildMorningBriefPushPayload(brief, 'https://example.com');
    expect(push.title).toBe(buildMorningBriefSubject(brief));
    expect(push.body).toBe(brief.headline);
    expect(push.url).toBe('https://example.com/events/atai/me');
    expect(push.tag).toBe(`morning-brief-${brief.eventId}-${brief.dayKey}-${brief.role}`);
  });

  it('falls back to a relative push URL when no base is configured', () => {
    const push = buildMorningBriefPushPayload(brief, null);
    expect(push.url).toBe(brief.deepLinkPath);
  });
});
