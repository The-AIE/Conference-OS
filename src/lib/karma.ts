/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Karma award service (#54 / #244).
 *
 * Award points from a DB-driven KarmaActivity catalog into an append-only
 * KarmaLedgerEntry ledger. Score = SUM(ledger.points) per clerkUserId.
 *
 * One-time activities (e.g. profile_complete) are idempotent: a second award
 * for the same clerkUserId + activityKey is a no-op. Multi-award activities
 * always append a new ledger row.
 *
 * Best-effort: call {@link tryAwardKarma} from parent flows so a karma failure
 * never blocks registration, CFP, review, etc.
 */

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';

/** Activity keys that may be awarded at most once per user (ever). */
export const ONE_TIME_ACTIVITY_KEYS = new Set<string>([
  'profile_complete',
  'meetup_member',
]);

export type AwardKarmaOptions = {
  eventId?: string | null;
  metadata?: Record<string, unknown> | null;
};

export type AwardKarmaResult =
  | {
      awarded: true;
      entryId: string;
      points: number;
      activityKey: string;
    }
  | {
      awarded: false;
      reason:
        | 'missing_activity'
        | 'inactive_activity'
        | 'already_awarded'
        | 'invalid_user';
      activityKey: string;
    };

/** Default catalog used by seed + admin "ensure defaults". Upsert by key. */
export const DEFAULT_KARMA_ACTIVITIES: ReadonlyArray<{
  key: string;
  label: string;
  points: number;
  description: string;
}> = [
  {
    key: 'profile_complete',
    label: 'Complete profile',
    points: 50,
    description: 'Fill out your attendee profile (once).',
  },
  {
    key: 'session_signup',
    label: 'Session sign-up',
    points: 10,
    description: 'Reserve a seat for a capacity-limited session.',
  },
  {
    key: 'review_submit',
    label: 'Submit a review',
    points: 25,
    description: 'Leave a conference review for an event.',
  },
  {
    key: 'refer_click',
    label: 'Referral click',
    points: 5,
    description:
      'A unique signed-in visitor lands via your referral (up to 10 per event).',
  },
  {
    key: 'refer_signup',
    label: 'Referral signup',
    points: 50,
    description: 'Someone registers using your referral.',
  },
  {
    key: 'share_content',
    label: 'Share content',
    points: 15,
    description: 'Share a session or event (tracked share actions).',
  },
  {
    key: 'cfp_submit',
    label: 'CFP submission',
    points: 30,
    description: 'Submit a talk proposal through the CFP.',
  },
  {
    key: 'meetup_member',
    label: 'Meetup group member',
    points: 25,
    description: 'Link your ATA Meetup membership (once).',
  },
  {
    key: 'meetup_attendance',
    label: 'Meetup attended',
    points: 5,
    description: 'Attend a community Meetup (per event).',
  },
] as const;

export function isOneTimeActivity(activityKey: string): boolean {
  return ONE_TIME_ACTIVITY_KEYS.has(activityKey);
}

/**
 * Heuristic for "profile looks complete enough" to earn profile_complete.
 * Requires a short bio plus at least two of workplace / jobTitle / location.
 */
export function isProfileCompleteEnough(profile: {
  bio?: string | null;
  workplace?: string | null;
  jobTitle?: string | null;
  city?: string | null;
  state?: string | null;
}): boolean {
  const bio = profile.bio?.trim() ?? '';
  if (bio.length < 20) return false;

  let filled = 0;
  if (profile.workplace?.trim()) filled += 1;
  if (profile.jobTitle?.trim()) filled += 1;
  if (profile.city?.trim() || profile.state?.trim()) filled += 1;
  return filled >= 2;
}

/**
 * Look up the active activity, optionally short-circuit one-time awards, and
 * write a ledger row snapshotting the activity's current points.
 */
export async function awardKarma(
  clerkUserId: string,
  activityKey: string,
  options: AwardKarmaOptions = {},
  client: Prisma.TransactionClient | typeof prisma = prisma
): Promise<AwardKarmaResult> {
  const uid = clerkUserId?.trim();
  const key = activityKey?.trim();
  if (!uid || !key) {
    return { awarded: false, reason: 'invalid_user', activityKey: key || '' };
  }

  const activity = await client.karmaActivity.findUnique({
    where: { key },
    select: { key: true, points: true, isActive: true },
  });

  if (!activity) {
    return { awarded: false, reason: 'missing_activity', activityKey: key };
  }
  if (!activity.isActive) {
    return { awarded: false, reason: 'inactive_activity', activityKey: key };
  }

  if (isOneTimeActivity(key)) {
    const existing = await client.karmaLedgerEntry.findFirst({
      where: { clerkUserId: uid, activityKey: key },
      select: { id: true },
    });
    if (existing) {
      return { awarded: false, reason: 'already_awarded', activityKey: key };
    }
  }

  const entry = await client.karmaLedgerEntry.create({
    data: {
      clerkUserId: uid,
      activityKey: key,
      points: activity.points,
      eventId: options.eventId ?? null,
      metadata:
        options.metadata != null
          ? (options.metadata as Prisma.InputJsonValue)
          : undefined,
    },
    select: { id: true, points: true },
  });

  return {
    awarded: true,
    entryId: entry.id,
    points: entry.points,
    activityKey: key,
  };
}

/**
 * Best-effort wrapper: never throws. Logs and returns null on failure so parent
 * actions (profile save, CFP, review, signup) stay non-blocking.
 */
export async function tryAwardKarma(
  clerkUserId: string,
  activityKey: string,
  options: AwardKarmaOptions = {},
  client: Prisma.TransactionClient | typeof prisma = prisma
): Promise<AwardKarmaResult | null> {
  try {
    return await awardKarma(clerkUserId, activityKey, options, client);
  } catch (err) {
    console.error(
      `[karma] award failed for ${activityKey} / ${clerkUserId}:`,
      err
    );
    return null;
  }
}

/** Sum of all ledger points for a user. */
export async function karmaScore(clerkUserId: string): Promise<number> {
  const uid = clerkUserId?.trim();
  if (!uid) return 0;

  const agg = await prisma.karmaLedgerEntry.aggregate({
    where: { clerkUserId: uid },
    _sum: { points: true },
  });
  return agg._sum.points ?? 0;
}

/**
 * Top karma scores for a simple leaderboard. Groups ledger rows in memory
 * (ledger is small at launch; replace with SQL group-by if volume grows).
 */
export async function karmaLeaderboard(
  limit = 20
): Promise<Array<{ clerkUserId: string; score: number }>> {
  const take = Math.min(Math.max(limit, 1), 100);
  const rows = await prisma.karmaLedgerEntry.findMany({
    select: { clerkUserId: true, points: true },
  });

  const totals = new Map<string, number>();
  for (const row of rows) {
    totals.set(row.clerkUserId, (totals.get(row.clerkUserId) ?? 0) + row.points);
  }

  return [...totals.entries()]
    .map(([clerkUserId, score]) => ({ clerkUserId, score }))
    .sort((a, b) => b.score - a.score || a.clerkUserId.localeCompare(b.clerkUserId))
    .slice(0, take);
}

/** Idempotent upsert of the default activity catalog by key. */
export async function seedDefaultKarmaActivities(): Promise<number> {
  let count = 0;
  for (const activity of DEFAULT_KARMA_ACTIVITIES) {
    await prisma.karmaActivity.upsert({
      where: { key: activity.key },
      create: {
        key: activity.key,
        label: activity.label,
        points: activity.points,
        description: activity.description,
        isActive: true,
      },
      // Re-seed does not overwrite organizer edits to points/label — only
      // ensures the row exists. Use create-only fields; update is a no-op touch.
      update: {},
    });
    count += 1;
  }
  return count;
}

export type KarmaActivityDisplay = {
  key: string;
  label: string;
  points: number;
  description: string | null;
};

/**
 * Active catalog rows for in-UI definitions. Points/label/description come
 * from the DB so popovers cannot drift from the values awardKarma snapshots.
 */
export async function listActiveKarmaActivities(): Promise<
  KarmaActivityDisplay[]
> {
  return prisma.karmaActivity.findMany({
    where: { isActive: true },
    orderBy: [{ points: 'desc' }, { label: 'asc' }],
    select: {
      key: true,
      label: true,
      points: true,
      description: true,
    },
  });
}
