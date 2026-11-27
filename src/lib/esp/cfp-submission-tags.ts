/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Beehiiv tags applied when a new CFP submission is created (#2309).
 *
 * One definition of a valid tag list, shared by the subscribe path and by
 * `KNOWN_FOREIGN_CONFIG_KEYS` so a later save of signup routing or field
 * mappings cannot drop or rewrite the list into a shape this code does
 * not recognize.
 *
 * Deliberately NOT `server-only`: pure data transform, no DB or env access.
 */

/**
 * Canonicalize a stored or submitted tag list.
 *
 * Accepts only an array of strings. Each entry is trimmed; blanks are
 * dropped; duplicates (after trim) collapse to the first occurrence.
 * A non-array, an array containing a non-string, or a list that is empty
 * after that cleanup returns `undefined` — callers then fall back to the
 * default tag or delete the config key. Never returns the original
 * reference, so extra properties cannot ride along.
 */
export function parseCfpSubmissionTags(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const seen = new Set<string>();
  const tags: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return undefined;
    const tag = entry.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }
  return tags.length > 0 ? tags : undefined;
}

/**
 * Calendar year of `startDate` in `timeZone`.
 *
 * No exported helper returns just that year. `applicationYear` uses UTC,
 * which is the wrong year for an event whose start instant falls on the
 * previous local date. `format-time.ts` `tzDate` returns a full display
 * string. This follows the same `Intl.DateTimeFormat#formatToParts`
 * approach as the private `calendarParts` in `public-header-nav.ts`.
 * An invalid zone falls back to UTC, then to the instant's UTC year.
 * An invalid date throws; callers that already hold a Prisma `DateTime`
 * do not hit that path.
 */
export function eventStartYear(
  startDate: Date,
  timeZone: string | null | undefined,
): number {
  const instant = startDate instanceof Date ? startDate : new Date(startDate);
  if (Number.isNaN(instant.getTime())) {
    throw new TypeError("Event start date is invalid");
  }
  const zone =
    typeof timeZone === "string" && timeZone.trim() ? timeZone.trim() : "UTC";
  return (
    yearInTimeZone(instant, zone) ??
    yearInTimeZone(instant, "UTC") ??
    instant.getUTCFullYear()
  );
}

function yearInTimeZone(date: Date, timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
    }).formatToParts(date);
    const raw = parts.find((part) => part.type === "year")?.value;
    if (!raw || !/^\d{4}$/.test(raw)) return null;
    return Number(raw);
  } catch {
    return null;
  }
}

/** Tag used when the organizer has not saved a list. */
export function defaultCfpSubmissionTags(
  startDate: Date,
  timeZone: string | null | undefined,
): string[] {
  return [`${eventStartYear(startDate, timeZone)} Speaker Submissions`];
}

/**
 * Organizer override when it parses, otherwise the year default.
 * `parseCfpSubmissionTags` does not throw on malformed config.
 */
export function resolveCfpSubmissionTags(
  stored: unknown,
  startDate: Date,
  timeZone: string | null | undefined,
): string[] {
  return (
    parseCfpSubmissionTags(stored) ??
    defaultCfpSubmissionTags(startDate, timeZone)
  );
}
