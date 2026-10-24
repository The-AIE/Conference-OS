/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Reviewed Meetup history for this deployment (#1983).
 *
 * The shipped list is empty. A deployment adds rows for its own group.
 * scripts/extract-meetup-history.mjs regenerates the file; classification
 * stays a reviewed decision and is never inferred here.
 *
 * `hostedBy` values:
 * - the deployment's hosted class (`MEETUP_HOSTED_CLASS`, or the value a
 *   caller passes): this deployment hosted the event. Only these rows are
 *   backfilled. The string is configuration, not a name baked into the tree.
 * - "partner": another organization hosted it. Never backfilled.
 * - "unreviewed": not yet classified. Never backfilled.
 *
 * A missing, blank, or reserved class throws when any row is present. It
 * does not default to hosted, and it does not default to not hosted. An
 * empty list has nothing to classify, so it returns empty without a class.
 */
import history from "../../prisma/seed-data/meetup-history.json";
import { prisma } from "./db";

/** Env name only. The value is this deployment's hosted classification. */
export const MEETUP_HOSTED_CLASS_ENV = "MEETUP_HOSTED_CLASS";

const HOSTED_CLASS_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVED_HOSTED_CLASS = new Set(["partner", "unreviewed"]);

/** Any reviewed label. The hosted value is whatever the deployment configures. */
export type MeetupHostedBy = string;

export interface MeetupHistoryEntry {
  meetupId: string;
  title: string;
  dateTime: string;
  location: string | null;
  url: string;
  rsvpCount: number;
  hostedBy: MeetupHostedBy;
  note: string | null;
}

export const MEETUP_HISTORY: readonly MeetupHistoryEntry[] =
  history.events as MeetupHistoryEntry[];

/**
 * Hosted class for this deployment. Missing, blank, and the reserved labels
 * `partner` and `unreviewed` throw. The word "hosted" is not a fallback.
 */
export function requireHostedMeetupClass(value: string | null | undefined): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!HOSTED_CLASS_RE.test(trimmed) || RESERVED_HOSTED_CLASS.has(trimmed)) {
    throw new Error(`${MEETUP_HOSTED_CLASS_ENV} is not configured`);
  }
  return trimmed;
}

function configuredHostedClass(hostedClass: string | null | undefined): string | undefined {
  if (hostedClass !== undefined && hostedClass !== null) return hostedClass;
  return process.env[MEETUP_HOSTED_CLASS_ENV];
}

/** Past events this deployment hosted. Partner and unreviewed rows never count. */
export function hostedMeetupHistory(
  entries: readonly MeetupHistoryEntry[] = MEETUP_HISTORY,
  hostedClass?: string | null,
): MeetupHistoryEntry[] {
  const configured = configuredHostedClass(hostedClass);
  const explicit = hostedClass !== undefined && hostedClass !== null;
  // No row to accept or reject. Requiring a class here would fail every
  // unconfigured install whose history file is still the empty ship default.
  if (entries.length === 0 && !explicit && (configured == null || configured.trim() === "")) {
    return [];
  }
  const klass = requireHostedMeetupClass(configured);
  return entries.filter((entry) => entry.hostedBy === klass);
}

/**
 * Meetup ids of partner events. The daily sync stores whatever the group
 * lists while it is upcoming, so anything that counts our events must exclude
 * these ids as well as relying on the backfill.
 */
export function partnerMeetupIds(
  entries: readonly MeetupHistoryEntry[] = MEETUP_HISTORY,
): ReadonlySet<string> {
  return new Set(
    entries.filter((entry) => entry.hostedBy === "partner").map((entry) => entry.meetupId),
  );
}

/**
 * Inserts hosted history rows that MeetupEvent doesn't have yet. Create-only:
 * a row that already exists (for example one the daily sync stored while the
 * event was upcoming) is never overwritten, so running it on every sync is
 * safe.
 */
export async function backfillHostedMeetupHistory(
  db: Pick<typeof prisma, "meetupEvent"> = prisma,
  now: Date = new Date(),
  entries: readonly MeetupHistoryEntry[] = MEETUP_HISTORY,
  hostedClass?: string | null,
): Promise<number> {
  const data = hostedMeetupHistory(entries, hostedClass).map((entry) => ({
    meetupId: entry.meetupId,
    title: entry.title,
    dateTime: new Date(entry.dateTime),
    location: entry.location,
    rsvpCount: entry.rsvpCount,
    url: entry.url,
    description: null,
    syncedAt: now,
  }));
  if (data.length === 0) return 0;
  const { count } = await db.meetupEvent.createMany({ data, skipDuplicates: true });
  return count;
}
