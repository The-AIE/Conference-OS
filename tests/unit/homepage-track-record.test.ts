/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('@/lib/db', () => ({
  prisma: { meetupEvent: { findMany: vi.fn() }, event: { findMany: vi.fn() } },
}));

import type { HomeRenderContext } from '@/components/homepage-renderers';
import { loadTrackRecordData, renderTrackRecord, resolveHostedHistory } from '@/components/homepage/track-record';
import {
  DEFAULT_TRACK_RECORD_TITLE,
  parseTrackRecordConfig,
} from '@/components/homepage/track-record-config';
import {
  buildCountRules,
  buildTrackRecordData,
  countsAsHosted,
  fillSummaryTokens,
  ribbonSentence,
  type TrackRecordData,
} from '@/components/homepage/track-record-data';
import { prisma } from '@/lib/db';
import { hostedMeetupHistory, partnerMeetupIds, type MeetupHistoryEntry } from '@/lib/meetup-history';

const MEETUPS = prisma.meetupEvent.findMany as unknown as Mock;
const EVENTS = prisma.event.findMany as unknown as Mock;
const ARGS = { orgId: 'org-1', featuredEventId: null };
const NOW = new Date('2026-01-07T15:00:00.000Z'); // a Wednesday

function entry(meetupId: string, dateTime: string, hostedBy: MeetupHistoryEntry['hostedBy']): MeetupHistoryEntry {
  return { meetupId, title: meetupId, dateTime, location: null, url: 'https://www.meetup.com/', rsvpCount: 0, hostedBy, note: null };
}

const HOSTED = 'example-conf';
const HISTORY = [
  entry('hosted-2023', '2023-05-16T23:00:00.000Z', HOSTED),
  entry('partner-2025', '2025-10-01T21:00:00.000Z', 'partner'),
  entry('unreviewed-2025', '2025-10-15T21:00:00.000Z', 'unreviewed'),
  entry('hosted-last', '2025-11-04T17:00:00.000Z', HOSTED),
];
const RULES = buildCountRules(HISTORY, hostedMeetupHistory(HISTORY, HOSTED), partnerMeetupIds(HISTORY));

function row(meetupId: string, dateTime: string, url = `https://www.meetup.com/example-conf/events/${meetupId}/`) {
  return { meetupId, title: `Title ${meetupId}`, dateTime: new Date(dateTime), url };
}

function build(meetups: ReturnType<typeof row>[], conferences: { startDate: Date; endDate: Date }[] = []) {
  return buildTrackRecordData({ meetups, conferences, rules: RULES, now: NOW });
}

describe('TRACK_RECORD config parser', () => {
  it('trims strings, drops unknown keys, and keeps a safe call to action', () => {
    expect(
      parseTrackRecordConfig({
        eyebrow: ' Track record ',
        summary: ' {hostedCount} events since {since} ',
        extra: 'dropped',
        formats: [{ title: ' Lunch & Learns ', detail: ' online, Tuesdays ', x: 1 }, { title: 'No detail' }],
        membership: { value: ' 5,025 ', label: ' members on Meetup ', source: ' Meetup group page ' },
        cta: { label: ' Join Example Conf ', href: ' https://www.meetup.com/example-conf/ ' },
      }),
    ).toEqual({
      eyebrow: 'Track record',
      title: DEFAULT_TRACK_RECORD_TITLE,
      summary: '{hostedCount} events since {since}',
      formats: [{ title: 'Lunch & Learns', detail: 'online, Tuesdays' }],
      membership: { value: '5,025', label: 'members on Meetup', source: 'Meetup group page' },
      cta: { label: 'Join Example Conf', href: 'https://www.meetup.com/example-conf/' },
    });
    expect(parseTrackRecordConfig({ cta: { label: 'Events', href: '/events' } }).cta).toEqual({ label: 'Events', href: '/events' });
  });

  it('ignores unsafe links, too many formats, and a membership stat without a source', () => {
    for (const href of ['javascript:alert(1)', '//evil.example/x', 'http://www.meetup.com/', 'https://localhost/', '/a b']) {
      expect(parseTrackRecordConfig({ cta: { label: 'Go', href } }).cta).toBeNull();
    }
    const five = Array.from({ length: 5 }, (_, index) => ({ title: `T${index}`, detail: 'd' }));
    expect(parseTrackRecordConfig({ formats: five }).formats).toEqual([]);
    expect(parseTrackRecordConfig({ membership: { value: '5,025', label: 'members' } }).membership).toBeNull();
    expect(parseTrackRecordConfig(null)).toEqual(parseTrackRecordConfig({}));
  });
});

describe('TRACK_RECORD counting rules', () => {
  it('counts hosted history and newer unclassified rows, never partners or older unknowns', () => {
    const data = build([
      row('hosted-2023', '2023-05-16T23:00:00.000Z'),
      row('hosted-last', '2025-11-04T17:00:00.000Z'),
      row('partner-2025', '2025-10-01T21:00:00.000Z'),
      row('unreviewed-2025', '2025-12-01T21:00:00.000Z'),
      row('synced-before-review', '2025-10-20T21:00:00.000Z'),
      row('synced-after-review', '2025-12-02T17:00:00.000Z'),
    ]);
    expect(data?.hostedCount).toBe(3);
    expect(data?.since).toBe('May 2023');
  });

  it('returns nothing when no row counts', () => {
    expect(build([row('partner-2025', '2025-10-01T21:00:00.000Z')])).toBeNull();
    expect(build([])).toBeNull();
  });

  it('counts nothing when the reviewed history is empty, even if meetups are synced', () => {
    const emptyRules = buildCountRules([], hostedMeetupHistory([], HOSTED), partnerMeetupIds([]));
    expect(emptyRules.historyIds.size).toBe(0);
    expect(Number.isFinite(emptyRules.historyLatest)).toBe(false);
    expect(
      buildTrackRecordData({
        meetups: [row('synced-after-review', '2025-12-02T17:00:00.000Z')],
        conferences: [],
        rules: emptyRules,
        now: NOW,
      }),
    ).toBeNull();
  });

  it('does not open the newer-than-review window when every reviewed date is unparseable', () => {
    const broken = [entry('hosted-last', 'not-a-date', HOSTED)];
    const rules = buildCountRules(broken, hostedMeetupHistory(broken, HOSTED), partnerMeetupIds(broken));
    expect(countsAsHosted(row('synced-after-review', '2025-12-02T17:00:00.000Z'), rules)).toBe(false);
    expect(countsAsHosted(row('hosted-last', '2025-11-04T17:00:00.000Z'), rules)).toBe(true);
  });

  it('lists at most three upcoming non-partner events, soonest first, linking only https', () => {
    const data = build([
      row('hosted-last', '2025-11-04T17:00:00.000Z'),
      row('next-4', '2026-02-03T17:00:00.000Z'),
      row('next-2', '2026-01-20T17:00:00.000Z'),
      row('partner-2025', '2026-01-08T17:00:00.000Z'),
      row('next-1', '2026-01-13T17:00:00.000Z', 'http://insecure.example/'),
      row('next-3', '2026-01-27T17:00:00.000Z'),
    ]);
    expect(data?.upcoming.map((event) => event.title)).toEqual(['Title next-1', 'Title next-2', 'Title next-3']);
    expect(data?.upcoming[0]).toMatchObject({ dateLabel: 'Tue 13 Jan 2026', url: null });
    expect(data?.hostedCount).toBe(1);
  });
});

describe('TRACK_RECORD week bucketing', () => {
  it('ends with the current ISO week and buckets by the Eastern calendar across the year boundary', () => {
    const data = build([
      row('new-year-eve', '2025-12-31T17:00:00.000Z'),
      row('sunday-night-eastern', '2026-01-05T03:00:00.000Z'),
      row('this-week', '2026-01-06T17:00:00.000Z'),
    ]) as TrackRecordData;
    expect(data.weeks).toHaveLength(52);
    expect(data.weeks[0].start).toBe('2025-01-13');
    expect(data.weeks[50]).toMatchObject({ start: '2025-12-29', label: 'December 29, 2025', meetupCount: 2 });
    expect(data.weeks[51]).toMatchObject({ start: '2026-01-05', meetupCount: 1 });
    expect(ribbonSentence(data)).toBe('3 events in the last 52 weeks.');
  });

  it('marks every week a conference spans inside the window and names it', () => {
    const data = build([row('hosted-last', '2025-11-04T17:00:00.000Z')], [
      { startDate: new Date('2025-03-23T12:00:00.000Z'), endDate: new Date('2025-03-25T22:00:00.000Z') },
      { startDate: new Date('2024-03-20T12:00:00.000Z'), endDate: new Date('2024-03-22T22:00:00.000Z') },
    ]) as TrackRecordData;
    expect(data.weeks.filter((week) => week.conference).map((week) => week.start)).toEqual(['2025-03-17', '2025-03-24']);
    expect(ribbonSentence(data)).toBe('1 event in the last 52 weeks, including the conference week of March 23.');
  });

  it('fills summary tokens and leaves replacement patterns literal', () => {
    expect(fillSummaryTokens('{hostedCount} events since {since}: $& {since}', { hostedCount: 1234, since: 'May 2023' })).toBe(
      '1,234 events since May 2023: $& May 2023',
    );
  });
});

describe('TRACK_RECORD renderer', () => {
  const data = build(
    [row('hosted-2023', '2023-05-16T23:00:00.000Z'), row('synced-after-review', '2025-12-02T17:00:00.000Z'), row('next-1', '2026-01-13T17:00:00.000Z')],
    [{ startDate: new Date('2025-03-23T12:00:00.000Z'), endDate: new Date('2025-03-25T22:00:00.000Z') }],
  );
  const context = (trackRecord: unknown) => ({ sectionData: { trackRecord } }) as unknown as HomeRenderContext;
  const markup = (config: Record<string, unknown>, trackRecord: unknown = data) => {
    const node = renderTrackRecord(context(trackRecord), config);
    return node == null ? '' : renderToStaticMarkup(node as ReactElement);
  };

  it('renders the heading, filled summary, ribbon, formats, next up, membership, and call to action', () => {
    const html = markup({
      eyebrow: 'Track record',
      summary: '{hostedCount} events hosted on Meetup since {since}.',
      formats: [{ title: 'Lunch & Learns', detail: 'online' }],
      membership: { value: '5,025', label: 'members on Meetup', source: 'Meetup group page' },
      cta: { label: 'Join Example Conf', href: 'https://www.meetup.com/example-conf/' },
    });
    expect(html.match(/<h2/g)).toHaveLength(1);
    expect(html).not.toContain('<h1');
    expect(html).toContain(`>${DEFAULT_TRACK_RECORD_TITLE.replace("'", '&#x27;')}</h2>`);
    expect(html).toContain('2 events hosted on Meetup since May 2023.');
    expect(html.match(/data-ribbon-cell/g)).toHaveLength(52);
    expect(html.match(/data-week-state="conference"/g)).toHaveLength(2);
    // The ribbon sentence counts only the window; the 2023 event is outside it.
    expect(html).toContain('1 event in the last 52 weeks, including the conference week of March 23.');
    expect(html).toContain('Lunch &amp; Learns');
    expect(html).toContain('href="https://www.meetup.com/example-conf/events/next-1/"');
    expect(html).toContain('Tue 13 Jan 2026');
    expect(html).toContain('Meetup group page');
    expect(html).toContain('href="https://www.meetup.com/example-conf/"');
    expect(html).not.toContain('font-bold');
  });

  it('draws nothing without loaded data', () => {
    expect(markup({}, null)).toBe('');
    expect(markup({}, { hostedCount: 0, since: 'May 2023', weeks: [], conferenceStarts: [], upcoming: [] })).toBe('');
  });
});

describe('TRACK_RECORD loader', () => {
  beforeEach(() => {
    MEETUPS.mockReset();
    EVENTS.mockReset().mockResolvedValue([]);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('returns no track record when the reviewed history is empty, even if meetups are synced', async () => {
    MEETUPS.mockResolvedValue([
      row('event_293560842@meetup.com', '2023-05-16T23:00:00.000Z'),
      row('event_298532839@meetup.com', '2024-01-25T21:30:00.000Z'),
    ]);
    const result = await loadTrackRecordData(ARGS);
    expect(result).toEqual({});
    expect(EVENTS).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { AND: [publicEventListingWhere(), expect.objectContaining({ eventType: 'CONFERENCE', status: { in: ['PUBLISHED', 'COMPLETED'] } })] },
      }),
    );
  });

  it('never asks for a private conference, so none marks the public ribbon', async () => {
    MEETUPS.mockResolvedValue([row('event_293560842@meetup.com', '2023-05-16T23:00:00.000Z')]);
    await loadTrackRecordData(ARGS);
    expect(EVENTS).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { AND: expect.arrayContaining([publicEventListingWhere()]) },
      }),
    );
  });

  it('returns no data for an empty table so the section renders nothing', async () => {
    MEETUPS.mockResolvedValue([]);
    await expect(loadTrackRecordData(ARGS)).resolves.toEqual({});
  });

  it.each(['P2021', 'P2022'])('degrades quietly when storage is unavailable (%s)', async (code) => {
    MEETUPS.mockRejectedValue(Object.assign(new Error('unavailable'), { code }));
    await expect(loadTrackRecordData(ARGS)).resolves.toEqual({});
  });

  it('draws no section when history rows exist but no hosted class is configured', () => {
    expect(resolveHostedHistory(HISTORY, undefined)).toBeNull();
    expect(resolveHostedHistory(HISTORY, '  ')).toBeNull();
    expect(resolveHostedHistory(HISTORY, 'partner')).toBeNull();
    expect(resolveHostedHistory(HISTORY, HOSTED)?.length).toBeGreaterThan(0);
    // Nothing to accept or reject: an unconfigured install with no rows is fine.
    expect(resolveHostedHistory([], undefined)).toEqual([]);
  });

  it('rethrows other failures for the section-data aggregator to contain', async () => {
    MEETUPS.mockRejectedValue(new Error('boom'));
    await expect(loadTrackRecordData(ARGS)).rejects.toThrow('boom');
  });
});
