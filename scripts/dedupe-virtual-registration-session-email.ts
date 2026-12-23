/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Pre-migration dedupe for #578: VirtualRegistration @@unique([virtualSessionId, email]).
 *
 * Adding the unique index is additive-safe ONLY when no duplicate pairs exist.
 * Run this against nonprod first (scan + apply), then Production only with
 * Mark-authorized data mutation (DEDUP_FORCE=1) after a Neon branch rehearsal.
 *
 * Duplicate groups are keyed by (virtualSessionId, lower(trim(email))) so
 * case-only variants collapse to one row with a normalized lowercase email
 * (matching app write paths).
 *
 * Keep (winner) selection per group:
 *  1. Prefer row with registrationId set
 *  2. Prefer espSynced = true
 *  3. Prefer externalId set
 *  4. Prefer earliest createdAt, then smallest id
 *
 * Loser fields merge into the winner only when the winner field is empty
 * (fill-empty). Losers are then deleted.
 *
 * Usage:
 *   # Dry-run (default): list duplicate groups and planned actions
 *   npx tsx scripts/dedupe-virtual-registration-session-email.ts
 *
 *   # Apply merges + deletes
 *   npx tsx scripts/dedupe-virtual-registration-session-email.ts --apply
 *
 * Loopback targets and remote targets with a matching disposable stamp are
 * accepted. Protected or unstamped remote targets are refused unless the
 * single-run override DEDUP_FORCE=1 is set.
 */

import { overriddenByDisposableStamp } from "@/lib/disposable-database-stamp";
import { createPrismaClient } from "@/lib/prisma-factory";
import {
  isProductionDatabaseHost,
  PRODUCTION_DATABASE_HOST_MARKER,
} from "./database-env-guard.mjs";
import { isMainModule } from "./lib/is-main.mjs";

/** Production Neon endpoint hostname fragment (same as seed guards). */
export const PRODUCTION_HOST_MARKER: string = PRODUCTION_DATABASE_HOST_MARKER;

export function isForbiddenProductionHost(
  databaseUrl: string | undefined,
  force: string | undefined,
): boolean {
  return isProductionDatabaseHost(databaseUrl) && force !== "1";
}

export function assertNotProductionDatabase(
  databaseUrl: string | undefined = process.env.DATABASE_URL,
  force: string | undefined = process.env.DEDUP_FORCE,
  exitFn: (code: number) => void = (code) => process.exit(code),
): void {
  if (isForbiddenProductionHost(databaseUrl, force)) {
    console.error(
      "\n🛑 Refusing dedupe: DATABASE_URL is not proven disposable.\n" +
        "   Use a matching disposable stamp, or set DEDUP_FORCE=1\n" +
        "   only after Mark-authorized Production data mutation (#578).\n",
    );
    exitFn(1);
  }
}

export type VirtualRegistrationDedupeRow = {
  id: string;
  virtualSessionId: string;
  email: string;
  registrationId: string | null;
  firstName: string;
  lastName: string;
  organization: string | null;
  joinedAt: Date | null;
  leftAt: Date | null;
  watchTimeSeconds: number | null;
  externalId: string | null;
  espSynced: boolean;
  createdAt: Date;
};

export type DedupeGroupPlan = {
  virtualSessionId: string;
  /** Normalized (lower/trim) email key for the group. */
  emailKey: string;
  winnerId: string;
  loserIds: string[];
  /** Fields that will be written on the winner (fill-empty merge + email normalize). */
  winnerPatch: Partial<{
    email: string;
    registrationId: string;
    firstName: string;
    lastName: string;
    organization: string;
    joinedAt: Date;
    leftAt: Date;
    watchTimeSeconds: number;
    externalId: string;
    espSynced: boolean;
  }>;
  rowCount: number;
};

function normalizeEmailKey(email: string): string {
  return email.trim().toLowerCase();
}

function emptyToNull(value: string | null | undefined): string | null {
  const t = value?.trim();
  return t ? t : null;
}

/**
 * Rank for winner selection. Higher score wins. Tie-break: earlier createdAt,
 * then lexicographically smaller id.
 */
export function compareWinnerRank(
  a: VirtualRegistrationDedupeRow,
  b: VirtualRegistrationDedupeRow,
): number {
  const score = (r: VirtualRegistrationDedupeRow) =>
    (r.registrationId ? 4 : 0) +
    (r.espSynced ? 2 : 0) +
    (r.externalId?.trim() ? 1 : 0);

  const scoreDiff = score(b) - score(a);
  if (scoreDiff !== 0) return scoreDiff;

  const aTime = a.createdAt.getTime();
  const bTime = b.createdAt.getTime();
  if (aTime !== bTime) return aTime - bTime;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Pure planner: group rows by (virtualSessionId, lower(email)), pick winner,
 * build fill-empty patch, list losers to delete. Groups of size 1 are omitted.
 */
export function planVirtualRegistrationDedupe(
  rows: VirtualRegistrationDedupeRow[],
): DedupeGroupPlan[] {
  const groups = new Map<string, VirtualRegistrationDedupeRow[]>();
  for (const row of rows) {
    const key = `${row.virtualSessionId}\0${normalizeEmailKey(row.email)}`;
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }

  const plans: DedupeGroupPlan[] = [];
  for (const [, members] of groups) {
    if (members.length < 2) continue;

    const sorted = [...members].sort(compareWinnerRank);
    const winner = sorted[0]!;
    const losers = sorted.slice(1);
    const emailKey = normalizeEmailKey(winner.email);

    const winnerPatch: DedupeGroupPlan["winnerPatch"] = {};
    if (winner.email !== emailKey) {
      winnerPatch.email = emailKey;
    }

    for (const loser of losers) {
      if (!winner.registrationId && loser.registrationId) {
        winnerPatch.registrationId = loser.registrationId;
        winner.registrationId = loser.registrationId;
      }
      if (!emptyToNull(winner.firstName) && emptyToNull(loser.firstName)) {
        winnerPatch.firstName = loser.firstName.trim();
        winner.firstName = loser.firstName.trim();
      }
      if (!emptyToNull(winner.lastName) && emptyToNull(loser.lastName)) {
        winnerPatch.lastName = loser.lastName.trim();
        winner.lastName = loser.lastName.trim();
      }
      if (!emptyToNull(winner.organization) && emptyToNull(loser.organization)) {
        winnerPatch.organization = loser.organization!.trim();
        winner.organization = loser.organization!.trim();
      }
      if (!winner.joinedAt && loser.joinedAt) {
        winnerPatch.joinedAt = loser.joinedAt;
        winner.joinedAt = loser.joinedAt;
      }
      if (!winner.leftAt && loser.leftAt) {
        winnerPatch.leftAt = loser.leftAt;
        winner.leftAt = loser.leftAt;
      }
      if (
        (winner.watchTimeSeconds == null || winner.watchTimeSeconds === 0) &&
        loser.watchTimeSeconds != null &&
        loser.watchTimeSeconds > 0
      ) {
        winnerPatch.watchTimeSeconds = loser.watchTimeSeconds;
        winner.watchTimeSeconds = loser.watchTimeSeconds;
      }
      if (!winner.externalId?.trim() && loser.externalId?.trim()) {
        winnerPatch.externalId = loser.externalId.trim();
        winner.externalId = loser.externalId.trim();
      }
      if (!winner.espSynced && loser.espSynced) {
        winnerPatch.espSynced = true;
        winner.espSynced = true;
      }
    }

    plans.push({
      virtualSessionId: winner.virtualSessionId,
      emailKey,
      winnerId: winner.id,
      loserIds: losers.map((l) => l.id),
      winnerPatch,
      rowCount: members.length,
    });
  }

  return plans.sort((a, b) => {
    if (a.virtualSessionId !== b.virtualSessionId) {
      return a.virtualSessionId < b.virtualSessionId ? -1 : 1;
    }
    return a.emailKey < b.emailKey ? -1 : a.emailKey > b.emailKey ? 1 : 0;
  });
}

export function summarizeDedupePlan(plans: DedupeGroupPlan[]): {
  groups: number;
  rowsToDelete: number;
  winnersToPatch: number;
} {
  let rowsToDelete = 0;
  let winnersToPatch = 0;
  for (const p of plans) {
    rowsToDelete += p.loserIds.length;
    if (Object.keys(p.winnerPatch).length > 0) winnersToPatch += 1;
  }
  return { groups: plans.length, rowsToDelete, winnersToPatch };
}

function parseArgs(argv: string[]): { apply: boolean } {
  return { apply: argv.includes("--apply") };
}

export async function main(): Promise<void> {
  const { apply } = parseArgs(process.argv.slice(2));
  let client: ReturnType<typeof createPrismaClient> | undefined;
  try {
    if (
      isForbiddenProductionHost(process.env.DATABASE_URL, process.env.DEDUP_FORCE) &&
      !(await overriddenByDisposableStamp(
        process.env.DATABASE_URL,
        () => (client ??= createPrismaClient()),
        console.log,
      ))
    ) {
      assertNotProductionDatabase();
      return;
    }

    const prisma = client ??= createPrismaClient();
    const rows = await prisma.virtualRegistration.findMany({
      select: {
        id: true,
        virtualSessionId: true,
        email: true,
        registrationId: true,
        firstName: true,
        lastName: true,
        organization: true,
        joinedAt: true,
        leftAt: true,
        watchTimeSeconds: true,
        externalId: true,
        espSynced: true,
        createdAt: true,
      },
      orderBy: { createdAt: "asc" },
    });

    const plans = planVirtualRegistrationDedupe(rows);
    const summary = summarizeDedupePlan(plans);

    console.log(
      `VirtualRegistration rows: ${rows.length} total; ` +
        `${summary.groups} duplicate group(s); ` +
        `${summary.rowsToDelete} row(s) to delete; ` +
        `${summary.winnersToPatch} winner(s) to patch.`,
    );

    if (plans.length === 0) {
      console.log(
        "No duplicates. Safe to apply @@unique([virtualSessionId, email]).",
      );
      return;
    }

    for (const plan of plans) {
      console.log(
        `  group session=${plan.virtualSessionId} email=${plan.emailKey} ` +
          `rows=${plan.rowCount} keep=${plan.winnerId} ` +
          `delete=[${plan.loserIds.join(",")}] ` +
          `patch=${JSON.stringify(
            Object.fromEntries(
              Object.entries(plan.winnerPatch).map(([k, v]) => [
                k,
                v instanceof Date ? v.toISOString() : v,
              ]),
            ),
          )}`,
      );
    }

    if (!apply) {
      console.log(
        "\nDry-run only. Re-run with --apply to merge and delete losers.\n" +
          "After apply succeeds with 0 remaining groups, land the unique index.",
      );
      return;
    }

    let deleted = 0;
    let patched = 0;
    for (const plan of plans) {
      if (Object.keys(plan.winnerPatch).length > 0) {
        await prisma.virtualRegistration.update({
          where: { id: plan.winnerId },
          data: plan.winnerPatch,
        });
        patched += 1;
      }
      if (plan.loserIds.length > 0) {
        const result = await prisma.virtualRegistration.deleteMany({
          where: { id: { in: plan.loserIds } },
        });
        deleted += result.count;
      }
    }

    console.log(
      `Applied: patched ${patched} winner(s); deleted ${deleted} loser row(s).`,
    );

    // Verify no remaining duplicates under the same grouping.
    const remaining = await prisma.virtualRegistration.findMany({
      select: {
        id: true,
        virtualSessionId: true,
        email: true,
        registrationId: true,
        firstName: true,
        lastName: true,
        organization: true,
        joinedAt: true,
        leftAt: true,
        watchTimeSeconds: true,
        externalId: true,
        espSynced: true,
        createdAt: true,
      },
    });
    const still = planVirtualRegistrationDedupe(remaining);
    if (still.length > 0) {
      console.error(
        `WARNING: ${still.length} duplicate group(s) still present after apply.`,
      );
      process.exitCode = 2;
    } else {
      console.log(
        "Verified clean: no remaining (virtualSessionId, lower(email)) duplicates.",
      );
    }
  } finally {
    await client?.$disconnect();
  }
}

const isMain = isMainModule(import.meta.url);

if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
