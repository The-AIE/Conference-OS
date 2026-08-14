/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Achievement badges (#245).
 *
 * Badges are DB-driven definitions with JSON criteria. Evaluation supports:
 *   - { "minKarma": N }  — user karma score >= N
 *   - { "role": "speaker" | "sponsor" | ... } — user holds that role
 *
 * Award pass is idempotent via UserBadge @@unique([clerkUserId, badgeId]).
 * Deactivating a badge stops new awards; existing UserBadge rows remain.
 */

import { createLogger } from "@/lib/logger";
import { prisma } from '@/lib/db';
import { karmaScore } from '@/lib/karma';

const log = createLogger("lib-badges");

export type BadgeCriteria = {
  minKarma?: number;
  role?: string;
};

export type BadgeEvalContext = {
  karmaScore: number;
  /** Normalized lowercase role string(s) the user currently holds. */
  roles: readonly string[];
};

export type EvaluateBadgeResult = {
  met: boolean;
  reasons: string[];
};

/** Default ladder + role badges (space theme). Upsert by key. */
export const DEFAULT_BADGES: ReadonlyArray<{
  key: string;
  name: string;
  description: string;
  criteria: BadgeCriteria;
}> = [
  {
    key: 'liftoff',
    name: 'Liftoff',
    description: 'Earn 25 karma points.',
    criteria: { minKarma: 25 },
  },
  {
    key: 'orbit',
    name: 'Orbit',
    description: 'Earn 100 karma points.',
    criteria: { minKarma: 100 },
  },
  {
    key: 'moonwalker',
    name: 'Moonwalker',
    description: 'Earn 250 karma points.',
    criteria: { minKarma: 250 },
  },
  {
    key: 'voyager',
    name: 'Voyager',
    description: 'Earn 500 karma points.',
    criteria: { minKarma: 500 },
  },
  {
    key: 'interstellar',
    name: 'Interstellar',
    description: 'Earn 1,000 karma points.',
    criteria: { minKarma: 1000 },
  },
  {
    key: 'role_speaker',
    name: 'Speaker',
    description: 'Recognized as a conference speaker.',
    criteria: { role: 'speaker' },
  },
  {
    key: 'role_sponsor',
    name: 'Sponsor',
    description: 'Recognized as a sponsor contact.',
    criteria: { role: 'sponsor' },
  },
  {
    key: 'role_community_partner',
    name: 'Community Partner',
    description: 'Recognized as a community partner / promoter.',
    criteria: { role: 'promoter' },
  },
] as const;

/**
 * Parse loose criteria JSON into a typed shape. Unknown keys are ignored.
 * Returns null when criteria is missing or empty of supported fields.
 */
export function parseBadgeCriteria(raw: unknown): BadgeCriteria | null {
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;

  const obj = raw as Record<string, unknown>;
  const out: BadgeCriteria = {};

  if (typeof obj.minKarma === 'number' && Number.isFinite(obj.minKarma)) {
    out.minKarma = obj.minKarma;
  } else if (
    typeof obj.minKarma === 'string' &&
    obj.minKarma.trim() !== '' &&
    Number.isFinite(Number(obj.minKarma))
  ) {
    out.minKarma = Number(obj.minKarma);
  }

  if (typeof obj.role === 'string' && obj.role.trim()) {
    out.role = obj.role.trim().toLowerCase();
  }

  if (out.minKarma === undefined && out.role === undefined) return null;
  return out;
}

/**
 * Pure criteria evaluation — no I/O. All listed criteria fields must pass
 * (AND). Empty / unparseable criteria never auto-awards.
 */
export function evaluateBadgeCriteria(
  criteria: unknown,
  ctx: BadgeEvalContext
): EvaluateBadgeResult {
  const parsed = parseBadgeCriteria(criteria);
  if (!parsed) {
    return { met: false, reasons: ['no_criteria'] };
  }

  const reasons: string[] = [];
  let met = true;

  if (parsed.minKarma !== undefined) {
    if (ctx.karmaScore >= parsed.minKarma) {
      reasons.push(`minKarma:${parsed.minKarma}:ok`);
    } else {
      met = false;
      reasons.push(`minKarma:${parsed.minKarma}:fail`);
    }
  }

  if (parsed.role !== undefined) {
    const want = parsed.role.toLowerCase();
    const has = ctx.roles.some((r) => r.toLowerCase() === want);
    if (has) {
      reasons.push(`role:${want}:ok`);
    } else {
      met = false;
      reasons.push(`role:${want}:fail`);
    }
  }

  return { met, reasons };
}

export type AwardedBadge = {
  badgeId: string;
  key: string;
  name: string;
  newlyAwarded: boolean;
};

/**
 * Evaluate all active badges for a user and grant any newly met ones.
 * Idempotent: existing UserBadge rows are left alone (unique constraint).
 */
export async function awardEligibleBadges(
  clerkUserId: string,
  options: { roles?: readonly string[]; karmaScore?: number } = {}
): Promise<AwardedBadge[]> {
  const uid = clerkUserId?.trim();
  if (!uid) return [];

  const score =
    options.karmaScore !== undefined
      ? options.karmaScore
      : await karmaScore(uid);

  const roles = (options.roles ?? []).map((r) => r.toLowerCase());
  const ctx: BadgeEvalContext = { karmaScore: score, roles };

  const badges = await prisma.badge.findMany({
    where: { isActive: true },
    select: {
      id: true,
      key: true,
      name: true,
      criteria: true,
    },
  });

  const existing = await prisma.userBadge.findMany({
    where: { clerkUserId: uid },
    select: { badgeId: true },
  });
  const already = new Set(existing.map((e) => e.badgeId));

  const results: AwardedBadge[] = [];

  for (const badge of badges) {
    if (already.has(badge.id)) {
      results.push({
        badgeId: badge.id,
        key: badge.key,
        name: badge.name,
        newlyAwarded: false,
      });
      continue;
    }

    const evalResult = evaluateBadgeCriteria(badge.criteria, ctx);
    if (!evalResult.met) continue;

    try {
      await prisma.userBadge.create({
        data: {
          clerkUserId: uid,
          badgeId: badge.id,
        },
      });
      results.push({
        badgeId: badge.id,
        key: badge.key,
        name: badge.name,
        newlyAwarded: true,
      });
    } catch (err) {
      // Unique race: treat as already awarded.
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code?: string }).code === 'P2002'
      ) {
        results.push({
          badgeId: badge.id,
          key: badge.key,
          name: badge.name,
          newlyAwarded: false,
        });
        continue;
      }
      log.error(`[badges] award failed for ${badge.key} / ${uid}:`, err);
    }
  }

  return results;
}

/** Best-effort: never throws. */
export async function tryAwardEligibleBadges(
  clerkUserId: string,
  options: { roles?: readonly string[]; karmaScore?: number } = {}
): Promise<AwardedBadge[] | null> {
  try {
    return await awardEligibleBadges(clerkUserId, options);
  } catch (err) {
    log.error(`[badges] evaluate/award failed for ${clerkUserId}:`, err);
    return null;
  }
}

/** Earned badges for profile display, newest first. */
export async function listUserBadges(clerkUserId: string) {
  const uid = clerkUserId?.trim();
  if (!uid) return [];

  return prisma.userBadge.findMany({
    where: { clerkUserId: uid },
    include: {
      badge: {
        select: {
          id: true,
          key: true,
          name: true,
          description: true,
          iconUrl: true,
          isActive: true,
        },
      },
    },
    orderBy: { awardedAt: 'desc' },
  });
}

/** Idempotent upsert of the default badge catalog by key. */
export async function seedDefaultBadges(): Promise<number> {
  let count = 0;
  for (const badge of DEFAULT_BADGES) {
    await prisma.badge.upsert({
      where: { key: badge.key },
      create: {
        key: badge.key,
        name: badge.name,
        description: badge.description,
        criteria: badge.criteria,
        isActive: true,
      },
      // Do not overwrite organizer edits on re-seed.
      update: {},
    });
    count += 1;
  }
  return count;
}
