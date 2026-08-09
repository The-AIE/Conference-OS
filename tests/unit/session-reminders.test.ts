/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildReminderEmailBodies,
  buildReminderEmailSubject,
  buildReminderPushPayload,
  buildReminderSmsBody,
  computeReminderAt,
  DEFAULT_REMINDER_MINUTES_BEFORE,
  resolveReminderMinutesBefore,
  shouldScheduleReminder,
} from '../../src/lib/session-reminders';

describe('resolveReminderMinutesBefore', () => {
  it('defaults to 15 minutes', () => {
    expect(resolveReminderMinutesBefore(null, undefined)).toBe(
      DEFAULT_REMINDER_MINUTES_BEFORE
    );
    expect(resolveReminderMinutesBefore(undefined, '')).toBe(15);
  });

  it('prefers a positive integer override over env', () => {
    expect(resolveReminderMinutesBefore(30, '10')).toBe(30);
  });

  it('reads env when override is absent', () => {
    expect(resolveReminderMinutesBefore(null, '45')).toBe(45);
  });

  it('ignores invalid values', () => {
    expect(resolveReminderMinutesBefore(0, 'nope')).toBe(15);
    expect(resolveReminderMinutesBefore(-5, '-1')).toBe(15);
  });
});

describe('computeReminderAt', () => {
  it('subtracts the window from session start', () => {
    const start = new Date('2026-09-12T16:00:00.000Z');
    const at = computeReminderAt(start, 15);
    expect(at?.toISOString()).toBe('2026-09-12T15:45:00.000Z');
  });

  it('returns null for invalid dates', () => {
    expect(computeReminderAt('not-a-date', 15)).toBeNull();
  });
});

describe('shouldScheduleReminder', () => {
  const future = new Date(Date.now() + 60 * 60_000).toISOString();
  const past = new Date(Date.now() - 60 * 60_000).toISOString();

  it('only schedules SIGNED_UP future sessions', () => {
    expect(
      shouldScheduleReminder({ status: 'SIGNED_UP', sessionStartTime: future })
    ).toBe(true);
    expect(
      shouldScheduleReminder({
        status: 'WAITLISTED',
        sessionStartTime: future,
      })
    ).toBe(false);
    expect(
      shouldScheduleReminder({ status: 'CANCELLED', sessionStartTime: future })
    ).toBe(false);
    expect(
      shouldScheduleReminder({ status: 'SIGNED_UP', sessionStartTime: past })
    ).toBe(false);
  });
});

describe('buildReminderEmailSubject / bodies', () => {
  it('includes lead time and session title in the subject', () => {
    expect(
      buildReminderEmailSubject({
        sessionTitle: 'Intro to Agents',
        eventName: 'All Things AI',
        minutesBefore: 15,
      })
    ).toBe('Starting in 15 min: Intro to Agents · All Things AI');
  });

  it('builds text and html with room and speaker', () => {
    const { html, text } = buildReminderEmailBodies({
      attendeeName: 'Mark',
      sessionTitle: 'Intro to Agents',
      eventName: 'All Things AI',
      eventSlug: 'all-things-ai-2026',
      sessionStartTime: '2026-09-12T16:00:00.000Z',
      roomName: 'Ballroom A',
      speakerLabel: 'Ada Lovelace',
      minutesBefore: 15,
      timezone: 'UTC',
      baseUrl: 'https://example.com',
    });
    expect(text).toContain('Hi Mark');
    expect(text).toContain('Ballroom A');
    expect(text).toContain('Ada Lovelace');
    expect(text).toContain(
      'https://example.com/events/all-things-ai-2026/me/agenda'
    );
    expect(html).toContain('Intro to Agents');
    expect(html).toContain('Ballroom A');
    expect(html).not.toContain('<script');
  });

  it('escapes HTML in titles', () => {
    const { html } = buildReminderEmailBodies({
      attendeeName: '<script>',
      sessionTitle: 'A & B <C>',
      eventName: 'Event',
      eventSlug: 'e',
      sessionStartTime: '2026-09-12T16:00:00.000Z',
      minutesBefore: 15,
      baseUrl: 'https://example.com',
    });
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('A &amp; B &lt;C&gt;');
    expect(html).not.toContain('<script>');
  });
});

describe('buildReminderSmsBody', () => {
  it('includes lead time, title, room, and agenda link', () => {
    const body = buildReminderSmsBody({
      sessionTitle: 'Intro to Agents',
      eventName: 'All Things AI',
      eventSlug: 'all-things-ai-2026',
      minutesBefore: 15,
      roomName: 'Ballroom A',
      baseUrl: 'https://example.com',
    });
    expect(body).toContain('Starting in 15 min: Intro to Agents');
    expect(body).toContain('Where: Ballroom A');
    expect(body).toContain('All Things AI');
    expect(body).toContain(
      'https://example.com/events/all-things-ai-2026/me/agenda'
    );
    expect(body.length).toBeLessThanOrEqual(480);
  });

  it('omits the room line when absent', () => {
    const body = buildReminderSmsBody({
      sessionTitle: 'Intro to Agents',
      eventName: 'All Things AI',
      eventSlug: 'all-things-ai-2026',
      minutesBefore: 5,
      roomName: null,
      baseUrl: null,
    });
    expect(body).toContain('Starting in 5 min: Intro to Agents');
    expect(body).not.toContain('Where:');
    expect(body).toContain('/events/all-things-ai-2026/me/agenda');
  });
});

describe('buildReminderPushPayload', () => {
  it('builds a title, body, deep link, and per-signup tag', () => {
    const payload = buildReminderPushPayload({
      sessionTitle: 'Intro to Agents',
      eventName: 'All Things AI',
      eventSlug: 'all-things-ai-2026',
      minutesBefore: 15,
      roomName: 'Ballroom A',
      baseUrl: 'https://example.com',
      signupId: 'signup-1',
    });
    expect(payload.title).toBe(
      'Starting in 15 min: Intro to Agents · All Things AI'
    );
    expect(payload.body).toBe('All Things AI · Ballroom A');
    expect(payload.url).toBe(
      'https://example.com/events/all-things-ai-2026/me/agenda'
    );
    expect(payload.tag).toBe('session-reminder-signup-1');
  });

  it('falls back to a relative URL and drops the room when absent', () => {
    const payload = buildReminderPushPayload({
      sessionTitle: 'Intro to Agents',
      eventName: 'All Things AI',
      eventSlug: 'all-things-ai-2026',
      minutesBefore: 5,
      roomName: null,
      baseUrl: null,
      signupId: 'signup-2',
    });
    expect(payload.body).toBe('All Things AI');
    expect(payload.url).toBe('/events/all-things-ai-2026/me/agenda');
  });
});
