/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
// Vendored verbatim from mrhinkle/allthingsai-org tools/content-sync/tz.mjs @ fb3a3f0.
// Keep in lockstep with that file; conference-os-specific code lives in ../index.ts.
/**
 * tz.mjs — wall clock in a named zone to an exact epoch.
 *
 * Meetup publishes DTSTART either as a UTC instant (trailing Z) or as a wall
 * clock plus TZID. Turning the second form into an instant needs the zone's
 * offset AT THAT MOMENT, which is circular: the offset depends on the instant
 * we are trying to compute. Two passes settle it — the first guess is at most
 * one offset wrong, and the second evaluates the offset at a time within the
 * same DST regime as the answer except in the one-hour spring-forward gap,
 * where any answer is a fiction anyway and we take the later offset.
 *
 * No tz database is bundled: Intl already carries one.
 */

/** ms to add to an epoch to get the zone's wall clock, read as if it were UTC. */
function offsetMs(timeZone, epochMs) {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const p = Object.fromEntries(dtf.formatToParts(new Date(epochMs)).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second)) - epochMs;
}

/** True when Intl accepts the zone name. */
export function isValidTimeZone(timeZone) {
  if (typeof timeZone !== "string" || !timeZone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {{y:number,mo:number,d:number,h:number,mi:number,s:number}} wall
 * @param {string} timeZone
 * @returns {number} epoch ms
 */
export function wallClockToEpoch(wall, timeZone) {
  const asUtc = Date.UTC(wall.y, wall.mo - 1, wall.d, wall.h, wall.mi, wall.s);
  const firstOffset = offsetMs(timeZone, asUtc - offsetMs(timeZone, asUtc));
  const candidate = asUtc - firstOffset;

  /*
   * Two passes are right in the ordinary case and wrong at both DST edges,
   * because the wall clock there is either impossible or ambiguous.
   *
   * Spring forward: 02:30 does not exist. The two-pass answer round-trips to
   * 01:30, an hour before the requested time. RFC 5545 §3.3.5 says a local time
   * in the gap shifts forward by the offset change, so the intended instant is
   * the one that reads 03:30 — take the post-transition offset.
   *
   * Fall back: 02:30 happens twice. The two-pass answer can land on the second.
   * The first occurrence is the conventional reading, so prefer the earlier.
   */
  const roundTrip = offsetMs(timeZone, candidate);
  if (roundTrip !== firstOffset) {
    const alternative = asUtc - roundTrip;
    // Gap: neither candidate reproduces the requested wall clock. Shift forward.
    if (offsetMs(timeZone, alternative) !== roundTrip) return Math.max(candidate, alternative);
    return alternative;
  }
  // Ambiguous hour: an earlier instant showing the same wall clock wins.
  const earlier = candidate - 3_600_000;
  if (asUtc - offsetMs(timeZone, earlier) === earlier) return earlier;
  return candidate;
}

/** ISO 8601 with the zone's own offset, e.g. 2026-09-22T12:00:00-04:00. */
export function toOffsetIso(epochMs, timeZone) {
  const off = offsetMs(timeZone, epochMs);
  const sign = off < 0 ? "-" : "+";
  const abs = Math.abs(off);
  const hh = String(Math.floor(abs / 3_600_000)).padStart(2, "0");
  const mm = String(Math.floor((abs % 3_600_000) / 60_000)).padStart(2, "0");
  return `${new Date(epochMs + off).toISOString().slice(0, 19)}${sign}${hh}:${mm}`;
}
