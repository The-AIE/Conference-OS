/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Karma award service (#54 / #244 / #1066).
 *
 * Award points from a DB-driven KarmaActivity catalog into an append-only
 * KarmaLedgerEntry ledger. Score = SUM(ledger.points) per clerkUserId.
 *
 * One-time activities are idempotent: a second award for the same
 * clerkUserId + activityKey is a no-op. `isOneTime` is a column on
 * KarmaActivity (#1066); {@link ONE_TIME_ACTIVITY_KEYS} remains only as the
 * seed-default set for catalog bootstrap.
 *
 * Multi-award activities always append a new ledger row.
 *
 * Best-effort: call {@link tryAwardKarma} from parent flows so a karma failure
 * never blocks registration, CFP, review, etc.
 */

import { createLogger } from "@/lib/logger";
import { Prisma, type KarmaFulfillment } from '@prisma/client';
import { prisma } from '@/lib/db';

const log = createLogger("lib-karma");

/**
 * Seed-default one-time keys. Prefer the KarmaActivity.isOneTime column at
 * award time — this set is only used when seeding defaults and for the pure
 * helper {@link isOneTimeActivity} (tests / offline).
 */
export const ONE_TIME_ACTIVITY_KEYS = new Set<string>([
  'profile_complete',
  'profile_photo',
  'meetup_member',
  'follow_x',
  'follow_linkedin',
  'newsletter_subscribe',
  'follow_linkedin_person',
  'newsletter_subscribe_alt',
  'follow_facebook',
  'follow_instagram',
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

/** Length-prefix the user id so no delimiter ambiguity can collide claims. */
function oneTimeAwardKey(clerkUserId: string, activityKey: string): string {
  return `${clerkUserId.length}:${clerkUserId}:${activityKey}`;
}

function isPrismaUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/** Seed row shape for default + community signup catalog (#1066). */
export type DefaultKarmaActivitySeed = {
  key: string;
  label: string;
  points: number;
  description: string;
  eventDescription?: string | null;
  isOneTime?: boolean;
  fulfillment?: KarmaFulfillment | null;
  targetUrl?: string | null;
  providerKey?: string | null;
  providerConfig?: Prisma.InputJsonValue | null;
  incentiveCopy?: string | null;
  category?: string | null;
  iconUrl?: string | null;
  sortOrder?: number;
  /** When false, seed creates inactive (organizer must enable). Default true. */
  isActive?: boolean;
};

/**
 * Default catalog used by seed + admin "ensure defaults". Upsert by key.
 * Community signup actions (#1066) ship as seed rows with generic shape —
 * organizers set targetUrl / providerConfig / incentiveCopy per tenant.
 */
export const DEFAULT_KARMA_ACTIVITIES: ReadonlyArray<DefaultKarmaActivitySeed> =
  [
    {
      key: 'profile_complete',
      label: 'Complete profile',
      points: 50,
      description: 'Fill out your attendee profile (once).',
      eventDescription: 'Complete your attendee profile to unlock profile karma.',
      isOneTime: true,
      fulfillment: 'AUTOMATIC',
      category: 'profile',
      sortOrder: 0,
    },
    {
      key: 'profile_photo',
      label: 'Add a profile photo',
      points: 15,
      description: 'Upload a profile photo (once).',
      eventDescription: 'Add a profile photo to help others recognize you.',
      isOneTime: true,
      fulfillment: 'AUTOMATIC',
      category: 'profile',
      sortOrder: 0,
    },
    {
      key: 'session_signup',
      label: 'Session sign-up',
      points: 10,
      description: 'Reserve a seat for a capacity-limited session.',
      fulfillment: 'AUTOMATIC',
      category: 'session',
      sortOrder: 1,
    },
    {
      key: 'review_submit',
      label: 'Submit a review',
      points: 25,
      description: 'Leave a conference review for an event.',
      fulfillment: 'AUTOMATIC',
      category: 'review',
      sortOrder: 2,
    },
    {
      key: 'refer_click',
      label: 'Referral click',
      points: 5,
      description:
        'A unique signed-in visitor lands via your referral (up to 10 per event).',
      fulfillment: 'AUTOMATIC',
      category: 'referral',
      sortOrder: 3,
    },
    {
      key: 'refer_signup',
      label: 'Referral signup',
      points: 50,
      description: 'Someone registers using your referral.',
      fulfillment: 'AUTOMATIC',
      category: 'referral',
      sortOrder: 4,
    },
    {
      key: 'share_content',
      label: 'Share content',
      points: 15,
      description: 'Share a session or event (tracked share actions).',
      fulfillment: 'AUTOMATIC',
      category: 'share',
      sortOrder: 5,
    },
    {
      key: 'cfp_submit',
      label: 'CFP submission',
      points: 30,
      description: 'Submit a talk proposal through the CFP.',
      fulfillment: 'AUTOMATIC',
      category: 'cfp',
      sortOrder: 6,
    },
    {
      key: 'meetup_member',
      label: 'Meetup group member',
      points: 25,
      description: 'Link your Meetup membership (once).',
      eventDescription:
        'Link your Meetup membership to earn karma and stay in the community.',
      isOneTime: true,
      fulfillment: 'IN_APP',
      category: 'community',
      incentiveCopy: 'Join the community Meetup — members earn karma once.',
      sortOrder: 40,
    },
    {
      key: 'meetup_attendance',
      label: 'Meetup attended',
      points: 5,
      description: 'Attend a community Meetup (per event).',
      fulfillment: 'AUTOMATIC',
      category: 'community',
      sortOrder: 7,
    },
    // ── #1066 community signup actions (tenant-neutral seeds) ──────────
    {
      key: 'follow_x',
      label: 'Follow on X',
      points: 15,
      description: 'Follow the organizer on X (once).',
      eventDescription:
        'Follow the organizer on X. Points award when you open the follow link.',
      isOneTime: true,
      fulfillment: 'CLICK_OUT',
      category: 'social_follow',
      incentiveCopy: 'Stay in the loop on X — earn karma for following.',
      sortOrder: 10,
      // Inactive until organizer sets targetUrl (no hardcoded handles).
      isActive: false,
    },
    {
      key: 'follow_linkedin',
      label: 'Follow on LinkedIn',
      points: 15,
      description: 'Follow the organizer on LinkedIn (once).',
      eventDescription:
        'Follow the organizer company page on LinkedIn. Points award when you open the follow link.',
      isOneTime: true,
      fulfillment: 'CLICK_OUT',
      category: 'social_follow',
      incentiveCopy: 'Connect on LinkedIn — earn karma for following.',
      sortOrder: 20,
      isActive: false,
    },
    {
      key: 'newsletter_subscribe',
      label: 'Subscribe to the newsletter',
      points: 20,
      description: 'Subscribe to the organizer newsletter (once).',
      eventDescription:
        'Subscribe to the organizer newsletter with explicit consent. Karma awards only after a successful subscribe.',
      isOneTime: true,
      fulfillment: 'IN_APP',
      providerKey: 'beehiiv',
      providerConfig: {},
      category: 'newsletter',
      incentiveCopy: 'Get event updates by email — earn karma when you subscribe.',
      sortOrder: 30,
      isActive: false,
    },
    {
      key: 'follow_linkedin_person',
      label: 'Follow on LinkedIn (person)',
      points: 10,
      description: 'Follow a featured person on LinkedIn (once).',
      eventDescription:
        'Follow a featured person (e.g. organizer / founder) on LinkedIn. Points award when you open the follow link.',
      isOneTime: true,
      fulfillment: 'CLICK_OUT',
      category: 'social_follow',
      incentiveCopy: 'Follow a community leader on LinkedIn — earn karma once.',
      sortOrder: 50,
      isActive: false,
    },
    {
      key: 'newsletter_subscribe_alt',
      label: 'Subscribe to a second newsletter',
      points: 15,
      description: 'Subscribe to an alternate newsletter list (once).',
      eventDescription:
        'Subscribe to a second list (e.g. company newsletter) with explicit consent. Karma awards only after a successful subscribe.',
      isOneTime: true,
      fulfillment: 'IN_APP',
      providerKey: 'beehiiv',
      providerConfig: {},
      category: 'newsletter',
      incentiveCopy: 'Join the secondary list — earn karma when you subscribe.',
      sortOrder: 60,
      isActive: false,
    },
    {
      key: 'follow_facebook',
      label: 'Follow on Facebook',
      points: 15,
      description: 'Follow the organizer on Facebook (once).',
      eventDescription:
        'Follow the organizer Page on Facebook. Points award when you open the follow link.',
      isOneTime: true,
      fulfillment: 'CLICK_OUT',
      category: 'social_follow',
      incentiveCopy: 'Follow us on Facebook — earn karma for following.',
      sortOrder: 70,
      // Inactive until organizer sets targetUrl (no hardcoded handles).
      isActive: false,
    },
    {
      key: 'follow_instagram',
      label: 'Follow on Instagram',
      points: 15,
      description: 'Follow the organizer on Instagram (once).',
      eventDescription:
        'Follow the organizer on Instagram. Points award when you open the follow link.',
      isOneTime: true,
      fulfillment: 'CLICK_OUT',
      category: 'social_follow',
      incentiveCopy: 'Follow us on Instagram — earn karma for following.',
      sortOrder: 80,
      isActive: false,
    },
  ] as const;

/** Seed-default one-time check (does not read the DB). */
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
 *
 * One-time behavior reads KarmaActivity.isOneTime (#1066). Falls back to the
 * seed-default set only when the column is missing from the selected row
 * (should not happen after migration).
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
    select: { key: true, points: true, isActive: true, isOneTime: true },
  });

  if (!activity) {
    return { awarded: false, reason: 'missing_activity', activityKey: key };
  }
  if (!activity.isActive) {
    return { awarded: false, reason: 'inactive_activity', activityKey: key };
  }

  const oneTime =
    typeof activity.isOneTime === 'boolean'
      ? activity.isOneTime
      : isOneTimeActivity(key);

  if (oneTime) {
    const existing = await client.karmaLedgerEntry.findFirst({
      where: { clerkUserId: uid, activityKey: key },
      select: { id: true },
    });
    if (existing) {
      return { awarded: false, reason: 'already_awarded', activityKey: key };
    }
  }

  let entry: { id: string; points: number };
  try {
    entry = await client.karmaLedgerEntry.create({
      data: {
        clerkUserId: uid,
        activityKey: key,
        oneTimeKey: oneTime ? oneTimeAwardKey(uid, key) : null,
        points: activity.points,
        eventId: options.eventId ?? null,
        metadata:
          options.metadata != null
            ? (options.metadata as Prisma.InputJsonValue)
            : undefined,
      },
      select: { id: true, points: true },
    });
  } catch (error) {
    // Two first-time requests can both pass the historical ledger lookup.
    // The nullable unique claim is the database-enforced arbiter; the loser
    // gets the same idempotent result as a later retry.
    if (oneTime && isPrismaUniqueConstraintError(error)) {
      return { awarded: false, reason: 'already_awarded', activityKey: key };
    }
    throw error;
  }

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
    log.error(`[karma] award failed for ${activityKey} / ${clerkUserId}:`, err);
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

function seedCreateData(activity: DefaultKarmaActivitySeed) {
  return {
    key: activity.key,
    label: activity.label,
    points: activity.points,
    description: activity.description,
    eventDescription: activity.eventDescription ?? null,
    isOneTime:
      activity.isOneTime ?? ONE_TIME_ACTIVITY_KEYS.has(activity.key),
    fulfillment: activity.fulfillment ?? null,
    targetUrl: activity.targetUrl ?? null,
    providerKey: activity.providerKey ?? null,
    providerConfig:
      activity.providerConfig === undefined
        ? undefined
        : activity.providerConfig === null
          ? Prisma.JsonNull
          : activity.providerConfig,
    incentiveCopy: activity.incentiveCopy ?? null,
    category: activity.category ?? null,
    iconUrl: activity.iconUrl ?? null,
    sortOrder: activity.sortOrder ?? 0,
    isActive: activity.isActive !== false,
  };
}

/** Idempotent upsert of the default activity catalog by key. */
export async function seedDefaultKarmaActivities(): Promise<number> {
  let count = 0;
  for (const activity of DEFAULT_KARMA_ACTIVITIES) {
    const create = seedCreateData(activity);
    await prisma.karmaActivity.upsert({
      where: { key: activity.key },
      create: {
        key: create.key,
        label: create.label,
        points: create.points,
        description: create.description,
        eventDescription: create.eventDescription,
        isOneTime: create.isOneTime,
        fulfillment: create.fulfillment,
        targetUrl: create.targetUrl,
        providerKey: create.providerKey,
        providerConfig: create.providerConfig,
        incentiveCopy: create.incentiveCopy,
        category: create.category,
        iconUrl: create.iconUrl,
        sortOrder: create.sortOrder,
        isActive: create.isActive,
      },
      // Re-seed does not overwrite organizer edits to points/label/config —
      // only ensures the row exists.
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
