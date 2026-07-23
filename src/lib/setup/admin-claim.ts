/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * First-run admin claim (#506).
 *
 * The Clerk-only check-then-act path is racy: two concurrent first-run users
 * can both observe "no admin" and both write `role: admin`. This module owns a
 * DB-backed unique claim marker (`AdminClaim.claimKey = "admin"`) so the insert
 * is the atomic compare-and-set. Only the winner proceeds to the Clerk metadata
 * write.
 */

import { prisma } from "@/lib/db";

/** Fixed singleton key — must match AdminClaim.claimKey default. */
export const ADMIN_CLAIM_KEY = "admin" as const;

export type AdminClaimOutcome =
  | { outcome: "claimed" }
  | { outcome: "already_owned" }
  | { outcome: "taken"; claimedByClerkId: string | null };

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "P2002"
  );
}

/**
 * Store interface so unit tests can simulate a real unique-index race without
 * a live Postgres. Production uses {@link prismaAdminClaimStore}.
 */
export type AdminClaimStore = {
  create(input: {
    claimKey: string;
    claimedByClerkId: string;
  }): Promise<{ id: string }>;
  findByClaimKey(claimKey: string): Promise<{
    claimedByClerkId: string;
  } | null>;
  deleteIfOwner(input: {
    claimKey: string;
    claimedByClerkId: string;
  }): Promise<number>;
};

export const prismaAdminClaimStore: AdminClaimStore = {
  async create(input) {
    const row = await prisma.adminClaim.create({
      data: {
        claimKey: input.claimKey,
        claimedByClerkId: input.claimedByClerkId,
      },
      select: { id: true },
    });
    return row;
  },
  async findByClaimKey(claimKey) {
    return prisma.adminClaim.findUnique({
      where: { claimKey },
      select: { claimedByClerkId: true },
    });
  },
  async deleteIfOwner(input) {
    const result = await prisma.adminClaim.deleteMany({
      where: {
        claimKey: input.claimKey,
        claimedByClerkId: input.claimedByClerkId,
      },
    });
    return result.count;
  },
};

/**
 * Atomic first-run admin claim. Insert into `AdminClaim` with unique
 * `claimKey`. Concurrent losers receive `taken`; a retry by the same user is
 * `already_owned` (idempotent).
 */
export async function tryClaimAdminSlot(
  claimedByClerkId: string,
  store: AdminClaimStore = prismaAdminClaimStore,
  claimKey: string = ADMIN_CLAIM_KEY
): Promise<AdminClaimOutcome> {
  try {
    await store.create({ claimKey, claimedByClerkId });
    return { outcome: "claimed" };
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
  }

  const existing = await store.findByClaimKey(claimKey);
  if (existing?.claimedByClerkId === claimedByClerkId) {
    return { outcome: "already_owned" };
  }
  return {
    outcome: "taken",
    claimedByClerkId: existing?.claimedByClerkId ?? null,
  };
}

/**
 * True when the singleton claim row exists (admin slot already taken).
 * Prefer this over paginating Clerk for the setup gate when possible.
 */
export async function hasAdminClaimMarker(
  store: AdminClaimStore = prismaAdminClaimStore,
  claimKey: string = ADMIN_CLAIM_KEY
): Promise<boolean> {
  const existing = await store.findByClaimKey(claimKey);
  return Boolean(existing);
}

/**
 * Release a claim we just took, e.g. when a pre-migration Clerk admin is
 * discovered after winning the DB race. Only deletes if we still own the row.
 */
export async function releaseAdminClaimIfOwner(
  claimedByClerkId: string,
  store: AdminClaimStore = prismaAdminClaimStore,
  claimKey: string = ADMIN_CLAIM_KEY
): Promise<void> {
  await store.deleteIfOwner({ claimKey, claimedByClerkId });
}

/**
 * In-memory AdminClaimStore for unit tests. Models the unique constraint with
 * a Map so concurrent creates race correctly (only one insert succeeds).
 */
export function createInMemoryAdminClaimStore(): AdminClaimStore & {
  rows: Map<string, { id: string; claimedByClerkId: string }>;
} {
  const rows = new Map<string, { id: string; claimedByClerkId: string }>();
  let seq = 0;
  return {
    rows,
    async create(input) {
      // Yield so concurrent callers can interleave before the write.
      await Promise.resolve();
      if (rows.has(input.claimKey)) {
        const err = Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
        });
        throw err;
      }
      // Second yield after check models TOCTOU without a unique constraint —
      // but we re-check under the write path like a real unique index would.
      await Promise.resolve();
      if (rows.has(input.claimKey)) {
        const err = Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
        });
        throw err;
      }
      const id = `claim_${++seq}`;
      rows.set(input.claimKey, {
        id,
        claimedByClerkId: input.claimedByClerkId,
      });
      return { id };
    },
    async findByClaimKey(claimKey) {
      const row = rows.get(claimKey);
      return row ? { claimedByClerkId: row.claimedByClerkId } : null;
    },
    async deleteIfOwner(input) {
      const row = rows.get(input.claimKey);
      if (!row || row.claimedByClerkId !== input.claimedByClerkId) return 0;
      rows.delete(input.claimKey);
      return 1;
    },
  };
}

/**
 * Simulate N concurrent claim attempts against a shared store. Returns how
 * many got `claimed` / `already_owned` / `taken`. Exactly one `claimed` is the
 * success criterion for the #506 race fix.
 */
export async function simulateConcurrentAdminClaims(input: {
  clerkUserIds: string[];
  store?: AdminClaimStore;
}): Promise<{
  claimed: number;
  alreadyOwned: number;
  taken: number;
  outcomes: AdminClaimOutcome[];
}> {
  const store = input.store ?? createInMemoryAdminClaimStore();
  const outcomes = await Promise.all(
    input.clerkUserIds.map((id) => tryClaimAdminSlot(id, store))
  );
  return {
    claimed: outcomes.filter((o) => o.outcome === "claimed").length,
    alreadyOwned: outcomes.filter((o) => o.outcome === "already_owned").length,
    taken: outcomes.filter((o) => o.outcome === "taken").length,
    outcomes,
  };
}
