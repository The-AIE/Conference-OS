/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Meetup history (#1983). Only rows classified as hosted by this deployment
 * may count. Partner and unreviewed rows never reach MeetupEvent through
 * the backfill. The shipped file is empty.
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
  type MeetupHistoryEntry,
} from '@/lib/meetup-history';
import { syncMeetupEvents } from '@/lib/meetup';
import {
  mergeHistory,
  meetupIdFor,
  requireMeetupGroupSlug,
  serializeHistory,
  toHistoryEntry,
} from '../../scripts/extract-meetup-history.mjs';

const FILE = path.join(process.cwd(), 'prisma', 'seed-data', 'meetup-history.json');

function entry(partial: Partial<MeetupHistoryEntry> & Pick<MeetupHistoryEntry, 'meetupId' | 'hostedBy'>): MeetupHistoryEntry {
  return {
    title: partial.title ?? partial.meetupId,
    dateTime: partial.dateTime ?? '2024-01-01T00:00:00.000Z',
    location: partial.location ?? null,
    url: partial.url ?? `https://www.meetup.com/example-conf/events/${partial.meetupId}/`,
    rsvpCount: partial.rsvpCount ?? 1,
    note: partial.note ?? null,
    ...partial,
  };
}

const HOSTED = 'example-conf';

const CLASSIFIED: MeetupHistoryEntry[] = [
  entry({ meetupId: 'event_1@meetup.com', title: 'Example Conf Office Hours', hostedBy: HOSTED, dateTime: '2024-01-01T00:00:00.000Z' }),
  entry({ meetupId: 'event_2@meetup.com', title: 'Partner Summit', hostedBy: 'partner', note: 'Hosted by Acme.', dateTime: '2024-02-01T00:00:00.000Z' }),
  entry({ meetupId: 'event_3@meetup.com', title: 'Still Unreviewed', hostedBy: 'unreviewed', dateTime: '2024-03-01T00:00:00.000Z' }),
  entry({ meetupId: 'event_4@meetup.com', title: 'Example Conf Workshop', hostedBy: HOSTED, dateTime: '2024-04-01T00:00:00.000Z' }),
];

beforeEach(() => {
  mocks.createMany.mockReset().mockResolvedValue({ count: 3 });
  mocks.upsert.mockReset().mockResolvedValue({});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('committed Meetup history', () => {
  it('ships no events until a deployment adds reviewed rows', () => {
    expect(MEETUP_HISTORY).toEqual([]);
    expect(hostedMeetupHistory()).toEqual([]);
    expect(partnerMeetupIds().size).toBe(0);
  });

  it('is exactly what the extractor writes, so the file is never hand-formatted', () => {
    const raw = readFileSync(FILE, 'utf8');
    expect(serializeHistory(JSON.parse(raw))).toBe(raw);
    expect(JSON.parse(raw).events).toEqual([]);
  });
});

describe('classification', () => {
  it('counts only the hosted class, and a partner row without a note is still excluded', () => {
    expect(hostedMeetupHistory(CLASSIFIED, HOSTED).map((row) => row.meetupId)).toEqual([
      'event_1@meetup.com',
      'event_4@meetup.com',
    ]);
    expect([...partnerMeetupIds(CLASSIFIED)]).toEqual(['event_2@meetup.com']);
    const silentPartner = entry({
      meetupId: 'event_9@meetup.com',
      hostedBy: 'partner',
      note: '   ',
    });
    expect(hostedMeetupHistory([silentPartner], HOSTED)).toEqual([]);
    expect(partnerMeetupIds([silentPartner]).has('event_9@meetup.com')).toBe(true);
  });

  it('does not treat an unknown classification as hosted', () => {
    const unknown = entry({
      meetupId: 'event_8@meetup.com',
      hostedBy: 'mystery' as MeetupHistoryEntry['hostedBy'],
    });
    expect(hostedMeetupHistory([unknown], HOSTED)).toEqual([]);
    expect(partnerMeetupIds([unknown]).size).toBe(0);
  });

  it('includes a row whose classification is the configured tenant class', () => {
    const row = entry({ meetupId: 'event_10@meetup.com', title: 'Example Conf Office Hours', hostedBy: 'example-conf' });
    expect(hostedMeetupHistory([row], 'example-conf').map((item) => item.meetupId)).toEqual(['event_10@meetup.com']);
    vi.stubEnv('MEETUP_HOSTED_CLASS', 'example-conf');
    expect(hostedMeetupHistory([row]).map((item) => item.meetupId)).toEqual(['event_10@meetup.com']);
  });

  it('throws when the hosted classification is missing, blank, or reserved', () => {
    const row = entry({ meetupId: 'event_11@meetup.com', hostedBy: 'example-conf' });
    const wordHosted = entry({ meetupId: 'event_12@meetup.com', hostedBy: 'hosted' });
    expect(() => hostedMeetupHistory([row])).toThrow(/MEETUP_HOSTED_CLASS/);
    expect(() => hostedMeetupHistory([row], '')).toThrow(/MEETUP_HOSTED_CLASS/);
    expect(() => hostedMeetupHistory([row], '   ')).toThrow(/MEETUP_HOSTED_CLASS/);
    expect(() => hostedMeetupHistory([row], 'partner')).toThrow(/MEETUP_HOSTED_CLASS/);
    expect(() => hostedMeetupHistory([row], 'unreviewed')).toThrow(/MEETUP_HOSTED_CLASS/);
    expect(() => hostedMeetupHistory([wordHosted])).toThrow(/MEETUP_HOSTED_CLASS/);
    expect(() => hostedMeetupHistory([wordHosted], '')).toThrow(/MEETUP_HOSTED_CLASS/);
  });
});

describe('backfillHostedMeetupHistory', () => {
  it('inserts nothing when the shipped history is empty, and does not call createMany', async () => {
    await expect(backfillHostedMeetupHistory(undefined, new Date('2026-09-11T12:00:00.000Z'))).resolves.toBe(0);
    expect(mocks.createMany).not.toHaveBeenCalled();
  });

  it('inserts only hosted rows, create-only, with the sync time', async () => {
    const now = new Date('2026-09-11T12:00:00.000Z');
    mocks.createMany.mockResolvedValue({ count: 2 });
    await expect(backfillHostedMeetupHistory(undefined, now, CLASSIFIED, HOSTED)).resolves.toBe(2);

    expect(mocks.createMany).toHaveBeenCalledTimes(1);
    const { data, skipDuplicates } = mocks.createMany.mock.calls[0][0];
    expect(skipDuplicates).toBe(true);
    expect(data.map((row: { meetupId: string }) => row.meetupId)).toEqual([
      'event_1@meetup.com',
      'event_4@meetup.com',
    ]);
    for (const row of data) {
      expect(row.dateTime).toBeInstanceOf(Date);
      expect(row.description).toBeNull();
      expect(row.syncedAt).toBe(now);
    }
  });

  it('inserts a row classified as the configured tenant, and refuses to guess when the class is missing', async () => {
    const now = new Date('2026-09-11T12:00:00.000Z');
    const row = entry({ meetupId: 'event_10@meetup.com', hostedBy: 'example-conf' });
    mocks.createMany.mockResolvedValue({ count: 1 });
    await expect(backfillHostedMeetupHistory(undefined, now, [row], 'example-conf')).resolves.toBe(1);
    expect(mocks.createMany.mock.calls[0][0].data.map((item: { meetupId: string }) => item.meetupId)).toEqual([
      'event_10@meetup.com',
    ]);

    mocks.createMany.mockClear();
    vi.unstubAllEnvs();
    await expect(backfillHostedMeetupHistory(undefined, now, [row])).rejects.toThrow(/MEETUP_HOSTED_CLASS/);
    await expect(backfillHostedMeetupHistory(undefined, now, [row], '')).rejects.toThrow(/MEETUP_HOSTED_CLASS/);
    await expect(backfillHostedMeetupHistory(undefined, now, [row], '   ')).rejects.toThrow(/MEETUP_HOSTED_CLASS/);
    expect(mocks.createMany).not.toHaveBeenCalled();
  });

  it('does not insert when every row is unreviewed or a partner', async () => {
    const rows = CLASSIFIED.filter((row) => row.hostedBy !== HOSTED);
    await expect(backfillHostedMeetupHistory(undefined, new Date(), rows, HOSTED)).resolves.toBe(0);
    expect(mocks.createMany).not.toHaveBeenCalled();
  });
});

describe('syncMeetupEvents', () => {
  it.each([
    ['https://install.example/', 'Mozilla/5.0 (compatible; ConferenceOS/1.0; +https://install.example)'],
    ['', 'Mozilla/5.0 (compatible; ConferenceOS/1.0)'],
    ['https://install.example/path', 'Mozilla/5.0 (compatible; ConferenceOS/1.0)'],
  ])('identifies iCal with only the configured public origin (%s)', async (origin, expected) => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', origin);
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'fallback.example');
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('BEGIN:VCALENDAR\r\nEND:VCALENDAR'));
    vi.stubGlobal('fetch', fetchImpl);
    const result = await syncMeetupEvents('https://example.test/ical');
    expect(result.upserted).toBe(0);
    expect(new Headers(fetchImpl.mock.calls[0][1]?.headers).get('User-Agent')).toBe(expected);
  });

  it('backfills hosted history on every sync and reports the new rows', async () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:event_999@meetup.com',
      'DTSTART:20990101T170000Z',
      'SUMMARY:Future Lunch and Learn',
      'URL:https://www.meetup.com/example-conf/events/999/',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => ics })));

    const result = await syncMeetupEvents('https://example.test/ical');

    expect(mocks.createMany).not.toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(result.backfilled).toBe(0);
    expect(result.upserted).toBe(1);
  });
});

describe('extract-meetup-history helpers', () => {
  it('maps venue, online, and id the way the file expects', () => {
    const base = { id: '123', title: ' Talk ', dateTime: '2025-05-14T18:00:00-04:00', eventUrl: 'https://www.meetup.com/example-conf/events/123/', rsvps: { totalCount: 7 } };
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

describe('extract-meetup-history group slug', () => {
  it('throws when the slug is missing, blank, or malformed', () => {
    vi.stubEnv('MEETUP_GROUP_SLUG', '');
    expect(() => requireMeetupGroupSlug()).toThrow(/MEETUP_GROUP_SLUG is not configured/);
    expect(() => requireMeetupGroupSlug(undefined)).toThrow(/is not configured/);
    expect(() => requireMeetupGroupSlug('')).toThrow(/is not configured/);
    expect(() => requireMeetupGroupSlug('   ')).toThrow(/is not configured/);
    expect(() => requireMeetupGroupSlug('Example Conf')).toThrow(/is not configured/);
    expect(() => requireMeetupGroupSlug('../x')).toThrow(/is not configured/);
  });

  it('accepts a lowercase slug and does not fetch', () => {
    expect(requireMeetupGroupSlug('example-conf')).toBe('example-conf');
  });
});
