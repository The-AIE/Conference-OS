/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * ata-2026-mapping.mjs
 *
 * Pure (no I/O, no Prisma, no filesystem) mapping helpers for the
 * All Things AI 2026 session importer. Kept separate from
 * import-ata-2026-sessions.mjs so they can be unit-tested with
 * `node --test` in isolation from the database/Prisma client.
 *
 * JUDGMENT CALLS (documented per task requirement):
 *
 * 1. Date anchoring: the source data (sessions-data.ts) carries a
 *    `date` string per session, but one session
 *    (building-agents-with-granite) has the stale/wrong value
 *    "March 18, 2026" (a Wednesday; the real event was Mon Mar 23 /
 *    Tue Mar 24 2026) even though its `day` field correctly says
 *    "monday". Per the task spec we IGNORE the `date` string entirely
 *    and anchor purely off `day`: monday -> 2026-03-23, tuesday ->
 *    2026-03-24. This is the only safe source of truth since `day` is
 *    consistent for all 64 sessions and matches the real event dates.
 *
 * 2. Timezone: all times are wall-clock America/New_York (event venue,
 *    Durham NC). Both event days (Mar 23-24 2026) are in EDT (UTC-4),
 *    so a fixed -04:00 offset is correct for this specific event and
 *    avoids pulling in a full IANA tz library for one weekend.
 *
 * 3. Time range format: 63 of 64 sessions use a plain
 *    "H:MM AM/PM – H:MM AM/PM" range (en dash, U+2013). One session
 *    additionally carries a redundant " EDT" suffix
 *    ("12:00 PM – 1:00 PM EDT") — stripped before parsing since we
 *    already fix the offset to America/New_York. We also tolerate a
 *    plain hyphen or em dash as separators defensively, and a single
 *    time with no end (not present in the current dataset, but
 *    documented in the source interface as allowed) defaults the
 *    session to a 50-minute duration.
 *
 * 4. SessionType mapping: workshop, keynote, session, deep-thoughts,
 *    demo map per the task spec (deep-thoughts and demo both fold
 *    into TALK — there is no DEMO or DEEP_THOUGHTS value in the
 *    Prisma SessionType enum). lightning -> LIGHTNING and
 *    social -> NETWORKING are included for forward-compatibility with
 *    the source `type` union even though no 2026 session currently
 *    uses them (0 of 64). An unrecognized type throws rather than
 *    silently defaulting, so a future new type in the source data
 *    fails loudly instead of being mis-imported as TALK.
 *
 * 5. Track normalization: track names double as both "real" content
 *    tracks (AI Builders, AI Engineers, AI Users, AI Executives, AI in
 *    the Enterprise, AI Governance/Security & Compliance) and
 *    session-format labels (Workshop, Keynote, Closing Keynote, Deep
 *    Thoughts, Case Study/Demo) in the source data. We do not try to
 *    collapse these into one taxonomy — each distinct string becomes
 *    its own Track row on the event, matching how the source site
 *    already presents them. Normalization is limited to trimming
 *    incidental whitespace so accidental duplicates aren't created.
 */

export const EVENT_DAY_TO_DATE = Object.freeze({
  monday: '2026-03-23',
  tuesday: '2026-03-24',
});

/** venue-local fixed offset for both 2026 event days (America/New_York, EDT) */
export const ATA_2026_TZ_OFFSET = '-04:00';

export const SESSION_TYPE_MAP = Object.freeze({
  workshop: 'WORKSHOP',
  keynote: 'KEYNOTE',
  session: 'TALK',
  'deep-thoughts': 'TALK',
  demo: 'TALK',
  lightning: 'LIGHTNING',
  social: 'NETWORKING',
});

/**
 * Map a source `type` string to the Prisma SessionType enum value.
 * Throws on unrecognized input rather than silently defaulting.
 */
export function mapSessionType(type) {
  const mapped = SESSION_TYPE_MAP[type];
  if (!mapped) {
    throw new Error(`Unrecognized session type: ${JSON.stringify(type)}`);
  }
  return mapped;
}

/**
 * Map the source `day` field to the real, fixed event-date string
 * (YYYY-MM-DD), ignoring any stale/inconsistent `date` string that
 * may accompany it in the source data.
 */
export function mapDayToEventDate(day) {
  const date = EVENT_DAY_TO_DATE[day];
  if (!date) {
    throw new Error(`Unrecognized event day: ${JSON.stringify(day)}`);
  }
  return date;
}

/** Trim a track label; collapse internal runs of whitespace. */
export function normalizeTrack(name) {
  if (typeof name !== 'string' || !name.trim()) {
    throw new Error(`Invalid track name: ${JSON.stringify(name)}`);
  }
  return name.trim().replace(/\s+/g, ' ');
}

const TIME_TOKEN = /^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/;

function to24Hour(token) {
  const m = TIME_TOKEN.exec(token.trim());
  if (!m) throw new Error(`Bad time token: ${JSON.stringify(token)}`);
  let hour = parseInt(m[1], 10);
  const minute = parseInt(m[2], 10);
  const meridiem = m[3].toUpperCase();
  if (hour < 1 || hour > 12 || minute < 0 || minute > 59) {
    throw new Error(`Bad time token: ${JSON.stringify(token)}`);
  }
  if (meridiem === 'AM') {
    if (hour === 12) hour = 0;
  } else if (hour !== 12) {
    hour += 12;
  }
  return { hour, minute };
}

/**
 * Parse a session's (day, time) pair into concrete start/end Dates,
 * anchored to the real event date for `day` (see EVENT_DAY_TO_DATE)
 * and always in America/New_York (fixed -04:00 for both event days).
 *
 * Accepts:
 *   "12:15 PM – 1:15 PM"          (standard — en dash, no tz suffix)
 *   "12:00 PM – 1:00 PM EDT"      (redundant tz suffix — stripped)
 *   "9:00 AM - 10:00 AM"          (plain hyphen, tolerated)
 *   "9:00 AM — 10:00 AM"          (em dash, tolerated)
 *   "9:00 AM"                     (single time — end = start + 50min)
 */
export function parseSessionTime(day, timeStr) {
  const date = mapDayToEventDate(day);
  if (typeof timeStr !== 'string' || !timeStr.trim()) {
    throw new Error(`Empty time string for day=${day}`);
  }
  const stripped = timeStr.trim().replace(/\s*E[DS]T\s*$/i, '');
  const parts = stripped
    .split(/[–—-]/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (parts.length < 1 || parts.length > 2) {
    throw new Error(`Bad time range: ${JSON.stringify(timeStr)}`);
  }
  const toDate = (token) => {
    const { hour, minute } = to24Hour(token);
    const hh = String(hour).padStart(2, '0');
    const mm = String(minute).padStart(2, '0');
    const iso = `${date}T${hh}:${mm}:00${ATA_2026_TZ_OFFSET}`;
    const d = new Date(iso);
    if (isNaN(d.getTime())) throw new Error(`Unparseable date: ${iso}`);
    return d;
  };
  const start = toDate(parts[0]);
  const end = parts[1] ? toDate(parts[1]) : new Date(start.getTime() + 50 * 60 * 1000);
  if (end <= start) {
    throw new Error(`End before/equal to start for ${JSON.stringify(timeStr)} on ${day}`);
  }
  return { start, end };
}
