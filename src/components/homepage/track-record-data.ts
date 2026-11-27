/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * TRACK_RECORD counting and week bucketing (#1983). Pure: the loader passes
 * the MeetupEvent and Event rows and the committed Meetup history in, so every
 * rule here is testable without a database.
 */

import type { MeetupHistoryEntry } from '@/lib/meetup-history';

export const RIBBON_WEEKS = 52;
/** Calendar days, and so ISO weeks, are read where the events happen. */
export const TRACK_RECORD_TIME_ZONE = 'America/New_York';
const DAY_MS = 86_400_000;
const MAX_UPCOMING = 3;

export interface TrackRecordMeetupRow {
  meetupId: string;
  title: string;
  dateTime: Date;
  url: string;
}

export interface TrackRecordConferenceRow {
  startDate: Date;
  endDate: Date;
}

export interface TrackRecordWeek {
  /** Monday of the ISO week, YYYY-MM-DD. */
  start: string;
  /** The Monday written out, e.g. "September 8, 2025". */
  label: string;
  meetupCount: number;
  conference: boolean;
}

export interface TrackRecordUpcoming {
  title: string;
  dateTime: string;
  dateLabel: string;
  url: string | null;
}

export interface TrackRecordData {
  hostedCount: number;
  since: string;
  weeks: TrackRecordWeek[];
  conferenceStarts: string[];
  upcoming: TrackRecordUpcoming[];
}

export interface CountRules {
  hostedIds: ReadonlySet<string>;
  historyIds: ReadonlySet<string>;
  partnerIds: ReadonlySet<string>;
  historyLatest: number;
}

export function buildCountRules(
  history: readonly MeetupHistoryEntry[],
  hosted: readonly MeetupHistoryEntry[],
  partnerIds: ReadonlySet<string>,
): CountRules {
  const times = history.map((entry) => Date.parse(entry.dateTime)).filter(Number.isFinite);
  return {
    hostedIds: new Set(hosted.map((entry) => entry.meetupId)),
    historyIds: new Set(history.map((entry) => entry.meetupId)),
    partnerIds,
    // No reviewed row: there is no "newer than the last review" window.
    // -Infinity would count every synced meetup as hosted.
    historyLatest: times.length > 0 ? Math.max(...times) : Number.NaN,
  };
}

/**
 * Partner events never count. An empty reviewed history counts nothing:
 * there is no window of "newer than the last review". A reviewed hosted
 * event counts. An event the history doesn't know counts only when it is
 * newer than the last reviewed row. One the history knows but didn't
 * classify as hosted never does. A history whose dates do not parse does
 * not open that window either.
 */
export function countsAsHosted(
  row: Pick<TrackRecordMeetupRow, 'meetupId' | 'dateTime'>,
  rules: CountRules,
): boolean {
  if (rules.partnerIds.has(row.meetupId)) return false;
  if (rules.historyIds.size === 0) return false;
  if (rules.hostedIds.has(row.meetupId)) return true;
  if (rules.historyIds.has(row.meetupId)) return false;
  if (!Number.isFinite(rules.historyLatest)) return false;
  return row.dateTime.getTime() > rules.historyLatest;
}

function formatter(timeZone: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('en-US', { timeZone, ...options });
}

function part(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((candidate) => candidate.type === type)?.value ?? '';
}

const WEEK_LABEL = formatter('UTC', { month: 'long', day: 'numeric', year: 'numeric' });
const MONTH_YEAR = formatter('UTC', { month: 'long', year: 'numeric' });

/** "September 2025" for a week start (YYYY-MM-DD). */
export function monthYear(start: string): string {
  return MONTH_YEAR.format(new Date(`${start}T00:00:00Z`));
}

function httpsUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export function buildTrackRecordData({
  meetups,
  conferences,
  rules,
  now,
  timeZone = TRACK_RECORD_TIME_ZONE,
}: {
  meetups: readonly TrackRecordMeetupRow[];
  conferences: readonly TrackRecordConferenceRow[];
  rules: CountRules;
  now: Date;
  timeZone?: string;
}): TrackRecordData | null {
  const nowMs = now.getTime();
  const valid = meetups.filter((row) => Number.isFinite(row.dateTime.getTime()));
  const counted = valid.filter((row) => row.dateTime.getTime() < nowMs && countsAsHosted(row, rules));
  if (counted.length === 0) return null;

  const calendar = formatter(timeZone, { year: 'numeric', month: 'numeric', day: 'numeric' });
  const isoWeekStart = (date: Date) => {
    const parts = calendar.formatToParts(date);
    const day =
      Date.UTC(Number(part(parts, 'year')), Number(part(parts, 'month')) - 1, Number(part(parts, 'day'))) /
      DAY_MS;
    return day - ((new Date(day * DAY_MS).getUTCDay() + 6) % 7);
  };
  const first = isoWeekStart(now) - (RIBBON_WEEKS - 1) * 7;
  const weekIndex = (date: Date) => (isoWeekStart(date) - first) / 7;
  const weeks: TrackRecordWeek[] = Array.from({ length: RIBBON_WEEKS }, (_, index) => {
    const monday = new Date((first + index * 7) * DAY_MS);
    return {
      start: monday.toISOString().slice(0, 10),
      label: WEEK_LABEL.format(monday),
      meetupCount: 0,
      conference: false,
    };
  });

  let earliest = counted[0].dateTime;
  for (const row of counted) {
    if (row.dateTime.getTime() < earliest.getTime()) earliest = row.dateTime;
    const index = weekIndex(row.dateTime);
    if (index >= 0 && index < RIBBON_WEEKS) weeks[index].meetupCount += 1;
  }

  const conferenceStarts: string[] = [];
  const startLabel = formatter(timeZone, { month: 'long', day: 'numeric' });
  const ordered = conferences
    .filter((row) => Number.isFinite(row.startDate.getTime()) && Number.isFinite(row.endDate.getTime()))
    .sort((a, b) => a.startDate.getTime() - b.startDate.getTime());
  for (const { startDate, endDate } of ordered) {
    const from = Math.max(weekIndex(startDate), 0);
    const to = Math.min(weekIndex(endDate), RIBBON_WEEKS - 1);
    if (from > to) continue;
    for (let index = from; index <= to; index += 1) weeks[index].conference = true;
    conferenceStarts.push(startLabel.format(startDate));
  }

  const dateLabel = formatter(timeZone, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const upcoming = valid
    .filter((row) => row.dateTime.getTime() >= nowMs && !rules.partnerIds.has(row.meetupId))
    .sort((a, b) => a.dateTime.getTime() - b.dateTime.getTime())
    .slice(0, MAX_UPCOMING)
    .map((row) => {
      const parts = dateLabel.formatToParts(row.dateTime);
      return {
        title: row.title,
        dateTime: row.dateTime.toISOString(),
        dateLabel: `${part(parts, 'weekday')} ${part(parts, 'day')} ${part(parts, 'month')} ${part(parts, 'year')}`,
        url: httpsUrl(row.url),
      };
    });

  return {
    hostedCount: counted.length,
    since: formatter(timeZone, { month: 'long', year: 'numeric' }).format(earliest),
    weeks,
    conferenceStarts,
    upcoming,
  };
}

export function isTrackRecordData(value: unknown): value is TrackRecordData {
  if (value === null || typeof value !== 'object') return false;
  const data = value as Partial<TrackRecordData>;
  return (
    typeof data.hostedCount === 'number' &&
    data.hostedCount > 0 &&
    typeof data.since === 'string' &&
    Array.isArray(data.weeks) &&
    data.weeks.length === RIBBON_WEEKS &&
    Array.isArray(data.conferenceStarts) &&
    Array.isArray(data.upcoming)
  );
}

/** The ribbon's text equivalent for screen readers. */
export function ribbonSentence({ weeks, conferenceStarts }: Pick<TrackRecordData, 'weeks' | 'conferenceStarts'>): string {
  const count = weeks.reduce((sum, week) => sum + week.meetupCount, 0);
  const events = `${count} ${count === 1 ? 'event' : 'events'} in the last ${RIBBON_WEEKS} weeks`;
  if (conferenceStarts.length === 0) return `${events}.`;
  const last = conferenceStarts[conferenceStarts.length - 1];
  const dates =
    conferenceStarts.length === 1 ? last : `${conferenceStarts.slice(0, -1).join(', ')} and ${last}`;
  return `${events}, including the conference ${conferenceStarts.length === 1 ? 'week' : 'weeks'} of ${dates}.`;
}

/** Fills {hostedCount} and {since}; other text, `$` included, stays literal. */
export function fillSummaryTokens(summary: string, data: Pick<TrackRecordData, 'hostedCount' | 'since'>): string {
  return summary
    .replaceAll('{hostedCount}', () => data.hostedCount.toLocaleString('en-US'))
    .replaceAll('{since}', () => data.since);
}
