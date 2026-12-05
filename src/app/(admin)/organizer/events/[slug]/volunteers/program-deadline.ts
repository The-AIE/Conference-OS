/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Convert a datetime-local wall clock in an event IANA timezone to a UTC
 * ISO instant, and back. Offset comes from Intl parts interpreted as UTC,
 * so the result does not depend on the host timezone. A wall time that
 * does not exist, or that exists twice across a daylight-saving overlap,
 * returns null. No extra timezone package.
 */

const LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const OFFSET_PROBE_HOURS = 14;

function zoneOffsetMs(instant: Date, timeZone: string): number | null {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(instant);
  } catch {
    return null;
  }
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  const year = Number(read('year'));
  const month = Number(read('month'));
  const day = Number(read('day'));
  let hour = Number(read('hour'));
  const minute = Number(read('minute'));
  const second = Number(read('second'));
  if (hour === 24) hour = 0;
  if (![year, month, day, hour, minute, second].every((value) => Number.isFinite(value))) {
    return null;
  }
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  const instantAtSecond = instant.getTime() - instant.getUTCMilliseconds();
  return wall - instantAtSecond;
}

function pad(value: string): string {
  return value.padStart(2, '0');
}

/**
 * UTC instants whose wall clock in `timeZone` is exactly `wallMs`
 * (a `Date.UTC` reconstruction of the requested local minute).
 * Zero matches is a gap. More than one match is an overlap.
 */
function matchingInstants(wallMs: number, trimmed: string, timeZone: string): number[] {
  const matches = new Set<number>();
  for (let hour = -OFFSET_PROBE_HOURS; hour <= OFFSET_PROBE_HOURS; hour += 1) {
    const offset = zoneOffsetMs(new Date(wallMs + hour * 3_600_000), timeZone);
    if (offset === null) continue;
    const resolved = wallMs - offset;
    const resolvedOffset = zoneOffsetMs(new Date(resolved), timeZone);
    if (resolvedOffset === null) continue;
    const adjusted = wallMs - resolvedOffset;
    if (isoToZonedDateTimeLocal(new Date(adjusted).toISOString(), timeZone) === trimmed) {
      matches.add(adjusted);
    }
  }
  return [...matches];
}

/** UTC ISO instant for a `datetime-local` value in `timeZone`, or null. */
export function zonedDateTimeLocalToIso(
  local: string,
  timeZone: string,
): string | null {
  const trimmed = local.trim();
  if (!trimmed || !timeZone) return null;
  const match = LOCAL_PATTERN.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    return null;
  }
  try {
    const wallMs = Date.UTC(year, month - 1, day, hour, minute, 0);
    const matches = matchingInstants(wallMs, trimmed, timeZone);
    if (matches.length !== 1) return null;
    return new Date(matches[0]).toISOString();
  } catch {
    return null;
  }
}

/** `datetime-local` wall clock for an ISO instant in `timeZone`. */
export function isoToZonedDateTimeLocal(
  iso: string | null,
  timeZone: string,
): string {
  if (!iso || !timeZone) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const value = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((part) => part.type === type)?.value ?? '';
    let hour = value('hour');
    if (hour === '24') hour = '00';
    const year = value('year');
    const month = value('month');
    const day = value('day');
    const minute = value('minute');
    if (!year || !month || !day || !hour || !minute) return '';
    return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}`;
  } catch {
    return '';
  }
}
