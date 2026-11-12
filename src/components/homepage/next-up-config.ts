/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * NEXT_UP section config. The section itself is automatic: it spotlights the
 * nearest upcoming public event, so the home page follows the calendar
 * instead of waiting for someone to re-point the hero. Config only tunes the
 * presentation; an empty config is a complete, valid one.
 */

export const NEXT_UP_ACCEPTED_SHAPE =
  "{ eyebrow?: string (max 80, default 'Next up'); flagship?: 'show'|'hide' (default 'show'; the featured event rides alongside when it is a different, still-upcoming event); countdown?: 'show'|'hide' (default 'show') }";

export const MAX_NEXT_UP_EYEBROW_LENGTH = 80;

export interface NextUpConfig {
  eyebrow: string;
  /** 'hide' drops the featured-event companion card. Anything else shows it. */
  flagship: 'show' | 'hide';
  /** 'hide' drops the "In 8 days" chip. Anything else shows it. */
  countdown: 'show' | 'hide';
}

const DEFAULT_NEXT_UP_CONFIG = {
  eyebrow: 'Next up',
  flagship: 'show',
  countdown: 'show',
} as const satisfies Readonly<NextUpConfig>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function eyebrowOrDefault(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_NEXT_UP_CONFIG.eyebrow;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_NEXT_UP_EYEBROW_LENGTH) {
    return DEFAULT_NEXT_UP_CONFIG.eyebrow;
  }
  return trimmed;
}

/** Never null: malformed input degrades to the defaults, not to a hidden section. */
export function parseNextUpConfig(config: unknown): NextUpConfig {
  try {
    const input = isRecord(config) ? config : {};
    return {
      eyebrow: eyebrowOrDefault(input.eyebrow),
      flagship: input.flagship === 'hide' ? 'hide' : 'show',
      countdown: input.countdown === 'hide' ? 'hide' : 'show',
    };
  } catch {
    return { ...DEFAULT_NEXT_UP_CONFIG };
  }
}

const DAY_MS = 86_400_000;

/** Calendar day number (days since epoch) of an instant, read in a time zone. */
function calendarDayNumber(instant: Date, timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(instant);
    const read = (type: string) =>
      Number(parts.find((part) => part.type === type)?.value);
    const utc = Date.UTC(read('year'), read('month') - 1, read('day'));
    return Number.isFinite(utc) ? Math.round(utc / DAY_MS) : null;
  } catch {
    return null;
  }
}

/**
 * "Happening now", "Today", "Tomorrow" or "In N days", counted in calendar
 * days in the event's own time zone so an evening visitor is not told an
 * event tomorrow morning is "in 0 days". Null when the event is over or the
 * dates are unusable; an unknown zone falls back to UTC.
 */
/**
 * "Mar 27, 2026" or "Mar 27, 2026 – Mar 28, 2026", read in the event's own
 * time zone so the card shows the same calendar days as its countdown. A
 * missing or unknown zone falls back to UTC, as the countdown does.
 */
export function nextUpDateRange(
  start: Date,
  end: Date,
  timeZone?: string | null,
): string {
  const zone = typeof timeZone === 'string' && timeZone.trim() ? timeZone : 'UTC';
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  }
  const a = formatter.format(start);
  const b = formatter.format(end);
  return a === b ? a : `${a} – ${b}`;
}

export function nextUpTimingLabel(
  start: Date,
  end: Date,
  now: Date,
  timeZone?: string | null,
): string | null {
  const startMs = start.getTime();
  const endMs = end.getTime();
  const nowMs = now.getTime();
  if (![startMs, endMs, nowMs].every(Number.isFinite)) return null;
  if (nowMs > endMs) return null;
  if (nowMs >= startMs) return 'Happening now';

  const zone = typeof timeZone === 'string' && timeZone.trim() ? timeZone : 'UTC';
  const startDay =
    calendarDayNumber(start, zone) ?? calendarDayNumber(start, 'UTC');
  const today = calendarDayNumber(now, zone) ?? calendarDayNumber(now, 'UTC');
  if (startDay === null || today === null) return null;

  const days = startDay - today;
  if (days <= 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  return `In ${days} days`;
}
