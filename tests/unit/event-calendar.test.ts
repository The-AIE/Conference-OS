/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { format } from 'date-fns';
import { describe, expect, it } from 'vitest';
import {
  addCalendarDays,
  buildEventIcs,
  escapeIcsText,
  eventCalendarDays,
  eventCalendarEntry,
  eventCalendarLinks,
  eventCalendarLocation,
  foldIcsLine,
  formatCalendarDaysLabel,
  googleCalendarUrl,
  outlookCalendarUrl,
} from '../../src/lib/event-calendar';
import { formatEventDateRange } from '../../src/lib/format-time';
import { parseIcsEvents } from '../../src/lib/meetup';
import { isPublicRouteFallback } from '../../src/middleware';

// Example Conf as an events site stores it (instants, New York tz).
const EXAMPLE_CONF = {
  slug: 'example-conf-2027',
  name: 'Example Conf',
  description: 'Workshops, labs; and the conference, in Example City.',
  startDate: new Date('2027-04-18T12:00:00.000Z'),
  endDate: new Date('2027-04-20T22:00:00.000Z'),
  timezone: 'America/New_York',
  status: 'PUBLISHED',
  updatedAt: new Date('2026-09-20T22:32:00.000Z'),
  venue: {
    name: 'Example Hall',
    address: '1 Example St',
    city: 'Example City',
    state: 'EX',
    zip: '00000',
  },
};

const ORIGIN = 'https://events.example.org';

describe('calendar days', () => {
  // The site renders event dates in the event's own timezone (#147), through
  // `eventDisplayDays`; vitest pins TZ=UTC, the zone where reading the server
  // clock instead shows the wrong day. The calendar must print the same days
  // as the hero ('MMMM d, yyyy') and directory card ('MMM d, yyyy').
  it('uses the same calendar day the event hero and directory card show', () => {
    for (const [iso, day, heroLabel] of [
      ['2027-04-18T12:00:00.000Z', '2027-04-18', 'April 18, 2027'],
      // 9:30 PM EDT on April 18: the UTC day (April 19) is the wrong one.
      ['2027-04-19T01:30:00.000Z', '2027-04-18', 'April 18, 2027'],
      // Midnight UTC on both ends is a date-only save: its UTC day stands.
      ['2027-05-01T00:00:00.000Z', '2027-05-01', 'May 1, 2027'],
      ['2027-05-01T23:59:59.999Z', '2027-05-01', 'May 1, 2027'],
    ] as const) {
      const d = new Date(iso);
      expect(eventCalendarDays({ startDate: d, endDate: d, timezone: 'America/New_York' }).start).toBe(day);
      expect(formatEventDateRange(d, d, 'America/New_York')).toBe(heroLabel);
    }
  });

  it('2027-05-01T00:00:00Z with America/New_York matches the site label (no clock-value inference)', () => {
    // A v1 API instant and a date-only form save are the same stored value;
    // both are shown as May 1 by the hero, so the calendar says May 1 too.
    const start = new Date('2027-05-01T00:00:00Z');
    const end = new Date('2027-05-03T00:00:00Z');
    const days = eventCalendarDays({ startDate: start, endDate: end, timezone: 'America/New_York' });
    expect(days).toEqual({ start: '2027-05-01', endInclusive: '2027-05-03', endExclusive: '2027-05-04' });
    expect(format(start, 'MMMM d, yyyy')).toBe('May 1, 2027');
    expect(formatCalendarDaysLabel(days)).toBe('May 1–3, 2027');
    const entry = eventCalendarEntry({ ...EXAMPLE_CONF, startDate: start, endDate: end }, ORIGIN);
    const ics = buildEventIcs(entry);
    expect(ics).toContain('\r\nDTSTART;VALUE=DATE:20270501\r\n');
    expect(ics).toContain('\r\nDTEND;VALUE=DATE:20270504\r\n');
    expect(new URL(googleCalendarUrl(entry)).searchParams.get('dates')).toBe('20270501/20270504');
    expect(new URL(outlookCalendarUrl(entry, 'outlook.live.com')).searchParams.get('startdt')).toBe('2027-05-01');
  });

  it('reads each day in the event timezone', () => {
    const d = new Date('2027-04-19T01:30:00.000Z');
    expect(eventCalendarDays({ startDate: d, endDate: d, timezone: 'America/Los_Angeles' }).start).toBe(
      '2027-04-18'
    );
    expect(eventCalendarDays({ startDate: d, endDate: d, timezone: 'Asia/Tokyo' }).start).toBe('2027-04-19');
    // An invalid stored zone keeps the UTC day the site showed before.
    expect(eventCalendarDays({ startDate: d, endDate: d, timezone: 'Not/AZone' }).start).toBe('2027-04-19');
  });

  it('keeps an evening event whose end crosses midnight UTC on one all-day date', () => {
    // Dec 15, 2026, 6:00–8:30 PM ET, stored 23:00Z → 01:30Z the next UTC day.
    const social = {
      ...EXAMPLE_CONF,
      startDate: new Date('2026-12-15T23:00:00.000Z'),
      endDate: new Date('2026-12-16T01:30:00.000Z'),
    };
    const days = eventCalendarDays(social);
    expect(days).toEqual({ start: '2026-12-15', endInclusive: '2026-12-15', endExclusive: '2026-12-16' });
    expect(formatCalendarDaysLabel(days)).toBe('December 15, 2026');
    const ics = buildEventIcs(eventCalendarEntry(social, ORIGIN));
    expect(ics).toContain('\r\nDTSTART;VALUE=DATE:20261215\r\n');
    expect(ics).toContain('\r\nDTEND;VALUE=DATE:20261216\r\n');
  });

  it('makes the end exclusive (day after the last day)', () => {
    expect(eventCalendarDays(EXAMPLE_CONF)).toEqual({
      start: '2027-04-18',
      endInclusive: '2027-04-20',
      endExclusive: '2027-04-21',
    });
    expect(addCalendarDays('2027-12-31', 1)).toBe('2028-01-01');
    expect(addCalendarDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('handles a single-day event and never ends before it starts', () => {
    const summit = {
      startDate: new Date('2027-04-21T12:00:00.000Z'),
      endDate: new Date('2027-04-21T22:00:00.000Z'),
      timezone: 'America/New_York',
    };
    expect(eventCalendarDays(summit)).toEqual({
      start: '2027-04-21',
      endInclusive: '2027-04-21',
      endExclusive: '2027-04-22',
    });
    expect(
      eventCalendarDays({ ...summit, endDate: new Date('2027-04-01T12:00:00Z') })
        .endExclusive
    ).toBe('2027-04-22');
  });

  it('formats the page label', () => {
    expect(formatCalendarDaysLabel(eventCalendarDays(EXAMPLE_CONF))).toBe('April 18–20, 2027');
    expect(
      formatCalendarDaysLabel({ start: '2027-04-21', endInclusive: '2027-04-21', endExclusive: '2027-04-22' })
    ).toBe('April 21, 2027');
    expect(
      formatCalendarDaysLabel({ start: '2027-04-30', endInclusive: '2027-05-02', endExclusive: '2027-05-03' })
    ).toBe('April 30 – May 2, 2027');
    expect(
      formatCalendarDaysLabel({ start: '2027-12-31', endInclusive: '2028-01-01', endExclusive: '2028-01-02' })
    ).toBe('December 31, 2027 – January 1, 2028');
  });
});

describe('location', () => {
  it('joins venue, street and city/state/zip', () => {
    expect(eventCalendarLocation(EXAMPLE_CONF.venue)).toBe(
      'Example Hall, 1 Example St, Example City, EX 00000'
    );
  });

  it('skips blank parts (venue to be announced)', () => {
    expect(
      eventCalendarLocation({ name: 'Venue to be announced', address: '', city: 'Example City', state: 'EX' })
    ).toBe('Venue to be announced, Example City, EX');
    expect(eventCalendarLocation(null)).toBeNull();
    expect(eventCalendarLocation({ name: ' ', address: '' })).toBeNull();
  });
});

describe('ICS text escaping and folding', () => {
  it('escapes backslash, semicolon, comma and newlines', () => {
    expect(escapeIcsText('a\\b;c,d\ne\r\nf')).toBe('a\\\\b\\;c\\,d\\ne\\nf');
  });

  it('leaves short lines alone and folds long ones at 75 octets', () => {
    expect(foldIcsLine('SUMMARY:short')).toBe('SUMMARY:short');
    const long = `DESCRIPTION:${'x'.repeat(200)}`;
    const folded = foldIcsLine(long);
    const parts = folded.split('\r\n');
    expect(parts.length).toBeGreaterThan(1);
    const enc = new TextEncoder();
    for (const p of parts) expect(enc.encode(p).length).toBeLessThanOrEqual(75);
    for (const p of parts.slice(1)) expect(p.startsWith(' ')).toBe(true);
    expect(folded.replace(/\r\n /g, '')).toBe(long);
  });

  it('never splits a multi-byte character', () => {
    const long = `SUMMARY:${'é–'.repeat(60)}`;
    const folded = foldIcsLine(long);
    expect(folded.replace(/\r\n /g, '')).toBe(long);
    const enc = new TextEncoder();
    for (const p of folded.split('\r\n')) expect(enc.encode(p).length).toBeLessThanOrEqual(75);
  });
});

describe('buildEventIcs', () => {
  const ics = buildEventIcs(eventCalendarEntry(EXAMPLE_CONF, ORIGIN));

  it('is a CRLF VCALENDAR with an all-day exclusive-end VEVENT', () => {
    expect(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(ics.endsWith('END:VEVENT\r\nEND:VCALENDAR\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toContain('\n');
    expect(ics).toContain('\r\nDTSTART;VALUE=DATE:20270418\r\n');
    expect(ics).toContain('\r\nDTEND;VALUE=DATE:20270421\r\n');
    expect(ics).toContain('\r\nUID:example-conf-2027@events.example.org\r\n');
    expect(ics).toContain('\r\nDTSTAMP:20260920T223200Z\r\n');
    expect(ics).toContain('\r\nSUMMARY:Example Conf\r\n');
    expect(ics).toContain('\r\nMETHOD:PUBLISH\r\n');
    expect(ics).not.toContain('STATUS:CANCELLED');
  });

  it('escapes the location and description and links the event page', () => {
    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).toContain(
      'LOCATION:Example Hall\\, 1 Example St\\, Example City\\, EX 00000'
    );
    expect(unfolded).toContain(
      'DESCRIPTION:Workshops\\, labs\\; and the conference\\, in Example City.\\n\\nDetails: https://events.example.org/events/example-conf-2027'
    );
    expect(unfolded).toContain('URL:https://events.example.org/events/example-conf-2027');
  });

  it('round-trips through the repo ICS parser', () => {
    const [parsed] = parseIcsEvents(ics);
    expect(parsed.title).toBe('Example Conf');
    expect(parsed.dateTime.toISOString()).toBe('2027-04-18T00:00:00.000Z');
    expect(parsed.endDateTime?.toISOString()).toBe('2027-04-21T00:00:00.000Z');
    expect(parsed.location).toBe(
      'Example Hall, 1 Example St, Example City, EX 00000'
    );
    expect(parsed.description).toContain('labs; and the conference, in Example City.');
  });

  it('marks cancelled events', () => {
    const cancelled = buildEventIcs(
      eventCalendarEntry({ ...EXAMPLE_CONF, status: 'CANCELLED' }, ORIGIN)
    );
    expect(cancelled).toContain('\r\nSTATUS:CANCELLED\r\n');
  });

  it('omits empty optional properties', () => {
    const bare = buildEventIcs({
      uid: 'x@y',
      title: 'Bare',
      days: { start: '2027-01-01', endInclusive: '2027-01-01', endExclusive: '2027-01-02' },
      stamp: new Date('2026-01-01T00:00:00Z'),
    });
    expect(bare).not.toContain('LOCATION:');
    expect(bare).not.toContain('DESCRIPTION:');
    expect(bare).not.toContain('URL:');
  });
});

describe('calendar links', () => {
  const entry = eventCalendarEntry(EXAMPLE_CONF, ORIGIN);

  it('builds a Google Calendar template link with an exclusive end', () => {
    const url = new URL(googleCalendarUrl(entry));
    expect(url.origin + url.pathname).toBe('https://calendar.google.com/calendar/render');
    expect(url.searchParams.get('action')).toBe('TEMPLATE');
    expect(url.searchParams.get('text')).toBe('Example Conf');
    expect(url.searchParams.get('dates')).toBe('20270418/20270421');
    expect(url.searchParams.get('location')).toBe(
      'Example Hall, 1 Example St, Example City, EX 00000'
    );
    expect(url.searchParams.get('details')).toContain('Details: https://events.example.org/events/example-conf-2027');
  });

  it.each([
    ['outlook.live.com' as const],
    ['outlook.office.com' as const],
  ])('builds an all-day Outlook compose link on %s', (host) => {
    const url = new URL(outlookCalendarUrl(entry, host));
    expect(url.origin + url.pathname).toBe(`https://${host}/calendar/0/deeplink/compose`);
    expect(url.searchParams.get('path')).toBe('/calendar/action/compose');
    expect(url.searchParams.get('rru')).toBe('addevent');
    expect(url.searchParams.get('allday')).toBe('true');
    expect(url.searchParams.get('subject')).toBe('Example Conf');
    expect(url.searchParams.get('startdt')).toBe('2027-04-18');
    expect(url.searchParams.get('enddt')).toBe('2027-04-21');
    expect(url.searchParams.get('location')).toContain('Example City, EX 00000');
  });

  it('bundles the four save-the-date targets', () => {
    const links = eventCalendarLinks(EXAMPLE_CONF, ORIGIN);
    expect(links.icsHref).toBe('/events/example-conf-2027/calendar.ics');
    expect(links.google).toMatch(/^https:\/\/calendar\.google\.com\//);
    expect(links.outlookCom).toMatch(/^https:\/\/outlook\.live\.com\//);
    expect(links.microsoft365).toMatch(/^https:\/\/outlook\.office\.com\//);
  });

  it('the ICS route is a public (signed-out) path', () => {
    expect(isPublicRouteFallback('/events/example-conf-2027/calendar.ics')).toBe(true);
  });
});
