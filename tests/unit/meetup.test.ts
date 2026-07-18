/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, it, expect } from 'vitest';
import { parseIcsEvents } from '../../src/lib/meetup';

// Modeled on the live all-things-ai-live feed fetched during the
// Workstream D spike (2026-07-17): a VEVENT with TZID=America/New_York,
// a folded DESCRIPTION line, and escaped text.
const SAMPLE_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Meetup//RemoteApi//EN',
  'BEGIN:VEVENT',
  'UID:event_315468219@meetup.com',
  'DTSTAMP:20260717T120000Z',
  'DTSTART;TZID=America/New_York:20260722T080000',
  'DTEND;TZID=America/New_York:20260722T170000',
  'SUMMARY:Build an Agent Day - Atlanta',
  'DESCRIPTION:Join us for a full day of hands-on agent building\\, with ',
  ' lunch included.',
  'LOCATION:Atlanta Tech Village\\, Atlanta\\, GA',
  'URL:https://www.meetup.com/all-things-ai-live/events/315468219/',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:event_no_summary@meetup.com',
  'DTSTART:20260801T000000Z',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

describe('parseIcsEvents', () => {
  it('parses a VEVENT into a normalized event', () => {
    const events = parseIcsEvents(SAMPLE_ICS);
    expect(events).toHaveLength(1); // the UID-only/no-SUMMARY VEVENT is dropped
    const [e] = events;
    expect(e.meetupId).toBe('event_315468219@meetup.com');
    expect(e.title).toBe('Build an Agent Day - Atlanta');
    expect(e.url).toBe('https://www.meetup.com/all-things-ai-live/events/315468219/');
    expect(e.location).toBe('Atlanta Tech Village, Atlanta, GA');
  });

  it('converts America/New_York wall-clock time to UTC (EDT = UTC-4 in July)', () => {
    const [e] = parseIcsEvents(SAMPLE_ICS);
    expect(e.dateTime.toISOString()).toBe('2026-07-22T12:00:00.000Z');
    expect(e.endDateTime?.toISOString()).toBe('2026-07-22T21:00:00.000Z');
  });

  it('unfolds a multi-line DESCRIPTION and unescapes commas', () => {
    const [e] = parseIcsEvents(SAMPLE_ICS);
    expect(e.description).toBe(
      'Join us for a full day of hands-on agent building, with lunch included.'
    );
  });

  it('drops VEVENTs missing a UID or SUMMARY instead of throwing', () => {
    const events = parseIcsEvents(SAMPLE_ICS);
    expect(events.find((e) => e.meetupId === 'event_no_summary@meetup.com')).toBeUndefined();
  });

  it('parses a bare UTC DTSTART (Z suffix)', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:z-event@meetup.com',
      'DTSTART:20260801T130000Z',
      'SUMMARY:UTC Event',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const [e] = parseIcsEvents(ics);
    expect(e.dateTime.toISOString()).toBe('2026-08-01T13:00:00.000Z');
  });

  it('returns an empty array for malformed/empty input instead of throwing', () => {
    expect(parseIcsEvents('')).toEqual([]);
    expect(parseIcsEvents('not an ical file at all')).toEqual([]);
  });
});
