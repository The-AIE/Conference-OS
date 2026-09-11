/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Meetup history (#1983). The home page shows our track record, so only the
 * events All Things AI hosted may count. Partner events stay in the file with
 * a reason and never reach MeetupEvent through the backfill.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createMany: vi.fn(), upsert: vi.fn() }));
vi.mock('@/lib/db', () => ({
  prisma: { meetupEvent: { createMany: mocks.createMany, upsert: mocks.upsert } },
}));

import {
  MEETUP_HISTORY,
  backfillHostedMeetupHistory,
  hostedMeetupHistory,
  partnerMeetupIds,
} from '@/lib/meetup-history';
import { syncMeetupEvents } from '@/lib/meetup';
import {
  mergeHistory,
  meetupIdFor,
  serializeHistory,
  toHistoryEntry,
} from '../../scripts/extract-meetup-history.mjs';

const FILE = path.join(process.cwd(), 'prisma', 'seed-data', 'meetup-history.json');
const byTitle = (prefix: string) =>
  MEETUP_HISTORY.filter((entry) => entry.title.startsWith(prefix));

beforeEach(() => {
  mocks.createMany.mockReset().mockResolvedValue({ count: 3 });
  mocks.upsert.mockReset().mockResolvedValue({});
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('committed Meetup history', () => {
  it('lists each past event once, in date order, keyed like the daily sync', () => {
    const ids = MEETUP_HISTORY.map((entry) => entry.meetupId);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of MEETUP_HISTORY) {
      expect(entry.meetupId).toMatch(/^event_\d+@meetup\.com$/);
      expect(entry.url).toMatch(/^https:\/\/www\.meetup\.com\/all-things-ai-live\/events\/\d+\/$/);
      expect(new Date(entry.dateTime).toISOString()).toBe(entry.dateTime);
      expect(Number.isInteger(entry.rsvpCount)).toBe(true);
    }
    const dates = MEETUP_HISTORY.map((entry) => entry.dateTime);
    expect([...dates].sort()).toEqual(dates);
  });

  it('is exactly what the extractor writes, so the file is never hand-formatted', () => {
    const raw = readFileSync(FILE, 'utf8');
    expect(serializeHistory(JSON.parse(raw))).toBe(raw);
  });

  it('is fully classified, and every partner row says why', () => {
    expect(MEETUP_HISTORY.filter((entry) => entry.hostedBy === 'unreviewed')).toEqual([]);
    for (const entry of MEETUP_HISTORY.filter((e) => e.hostedBy === 'partner')) {
      expect(entry.note?.trim()).toBeTruthy();
    }
    expect(hostedMeetupHistory().length + partnerMeetupIds().size).toBe(MEETUP_HISTORY.length);
  });

  it('keeps partner events out of what we hosted', () => {
    for (const prefix of ['Agent Con Raleigh', 'Major League Hacking AI Roadshow', 'Frontier OOO:', 'The Triangle AI Summit']) {
      const rows = byTitle(prefix);
      expect(rows.length, prefix).toBeGreaterThan(0);
      expect(rows.every((row) => row.hostedBy === 'partner'), prefix).toBe(true);
    }
    for (const prefix of ['All Things AI Launchpad', 'Lunch and Learn: Tokenomics 101', 'Raleigh AI Meet and Greet']) {
      const rows = byTitle(prefix);
      expect(rows.length, prefix).toBeGreaterThan(0);
      expect(rows.every((row) => row.hostedBy === 'all-things-ai'), prefix).toBe(true);
    }
  });
});

describe('backfillHostedMeetupHistory', () => {
  it('inserts only hosted rows, create-only, with the sync time', async () => {
    const now = new Date('2026-09-11T12:00:00.000Z');
    await expect(backfillHostedMeetupHistory(undefined, now)).resolves.toBe(3);

    expect(mocks.createMany).toHaveBeenCalledTimes(1);
    const { data, skipDuplicates } = mocks.createMany.mock.calls[0][0];
    expect(skipDuplicates).toBe(true);
    expect(data).toHaveLength(hostedMeetupHistory().length);
    const partners = partnerMeetupIds();
    for (const row of data) {
      expect(partners.has(row.meetupId)).toBe(false);
      expect(row.dateTime).toBeInstanceOf(Date);
      expect(row.description).toBeNull();
      expect(row.syncedAt).toBe(now);
    }
  });
});

describe('syncMeetupEvents', () => {
  it('backfills hosted history on every sync and reports the new rows', async () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:event_999@meetup.com',
      'DTSTART:20990101T170000Z',
      'SUMMARY:Future Lunch and Learn',
      'URL:https://www.meetup.com/all-things-ai-live/events/999/',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => ics })));

    const result = await syncMeetupEvents('https://example.test/ical');

    expect(mocks.createMany).toHaveBeenCalledTimes(1);
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(result.backfilled).toBe(3);
    expect(result.upserted).toBe(1);
  });
});

describe('extract-meetup-history helpers', () => {
  it('maps venue, online, and id the way the file expects', () => {
    const base = { id: '123', title: ' Talk ', dateTime: '2025-05-14T18:00:00-04:00', eventUrl: 'https://www.meetup.com/all-things-ai-live/events/123/', rsvps: { totalCount: 7 } };
    expect(toHistoryEntry({ ...base, eventType: 'PHYSICAL', venues: [{ name: 'Boxyard RTP', city: 'Durham' }] })).toEqual({
      meetupId: meetupIdFor('123'),
      title: 'Talk',
      dateTime: '2025-05-14T22:00:00.000Z',
      location: 'Boxyard RTP, Durham',
      url: base.eventUrl,
      rsvpCount: 7,
      hostedBy: 'unreviewed',
      note: null,
    });
    expect(toHistoryEntry({ ...base, eventType: 'ONLINE', venues: [] }).location).toBe('Online');
  });

  it('keeps human classification on re-run and marks new events unreviewed', () => {
    const known = { ...toHistoryEntry({ id: '1', title: 'Old', dateTime: '2024-01-01T00:00:00Z', eventUrl: 'u1', eventType: 'ONLINE' }), hostedBy: 'partner', note: 'Theirs.' };
    const fresh = [
      toHistoryEntry({ id: '2', title: 'New', dateTime: '2025-01-01T00:00:00Z', eventUrl: 'u2', eventType: 'ONLINE' }),
      toHistoryEntry({ id: '1', title: 'Old (renamed)', dateTime: '2024-01-01T00:00:00Z', eventUrl: 'u1', eventType: 'ONLINE' }),
    ];
    const merged = mergeHistory([known], fresh);
    expect(merged.map((entry: { title: string }) => entry.title)).toEqual(['Old (renamed)', 'New']);
    expect(merged[0]).toMatchObject({ hostedBy: 'partner', note: 'Theirs.' });
    expect(merged[1]).toMatchObject({ hostedBy: 'unreviewed', note: null });
  });
});
