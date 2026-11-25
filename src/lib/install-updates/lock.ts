/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { randomUUID } from "node:crypto";
import {
  PROMOTE_LOCK_SCOPE,
  PROMOTE_LOCK_TTL_MS,
  PROMOTE_LOCK_COMMITTING_SUFFIX,
} from "./constants";
import type { PromoteLockPort } from "./types";

// Memory and Prisma leases that serialize one promote at a time.

export function createMemoryPromoteLock(
  now: () => number = Date.now,
): PromoteLockPort {
  const held = new Map<
    string,
    { holder: string; fence: string; expiresAt: number; committing: boolean }
  >();
  return {
    async acquire(installKey, holder) {
      const t = now();
      const existing = held.get(installKey);
      // A fresh existing claim always refuses, even when its holder string
      // matches this call's — the holder is derived from actor+target with
      // no per-request identity, so two genuinely concurrent calls from the
      // same actor targeting the same commit would otherwise both read
      // "it's mine" and both proceed. Idempotent retries are handled
      // separately via existingPromotionOutcome after a refused acquire.
      // A COMMITTING claim is NEVER reclaimable by TTL, no matter how
      // stale — see the `renew` comment below for why.
      if (existing && (existing.committing || existing.expiresAt > t)) {
        return { ok: false, holder: existing.holder };
      }
      const fence = randomUUID();
      held.set(installKey, {
        holder,
        fence,
        expiresAt: t + PROMOTE_LOCK_TTL_MS,
        committing: false,
      });
      return { ok: true, fence };
    },
    async renew(installKey, holder, fence) {
      // A matching fence is proof no one else has reclaimed this
      // installKey since our acquire. Beyond just extending the TTL, this
      // marks the claim COMMITTING: an in-flight remote write (the ref
      // PATCH) cannot itself be fenced by any token, since the token check
      // and the network call are unavoidably two separate steps -- a
      // caller could pass this exact check and then still stall past any
      // TTL before its PATCH lands, letting a reclaiming caller's PATCH
      // race it and get silently overwritten. The only way to make that
      // actually impossible (not just less likely) is: once a caller
      // reaches this point, NOTHING may reclaim its lease until it
      // explicitly releases -- a genuinely crashed caller now blocks
      // future promotes for this install until an operator manually
      // clears the stuck claim, which is the deliberate tradeoff for
      // closing the race rather than narrowing it.
      const existing = held.get(installKey);
      if (existing?.holder === holder && existing.fence === fence) {
        existing.expiresAt = now() + PROMOTE_LOCK_TTL_MS;
        existing.committing = true;
        return { ok: true };
      }
      return { ok: false };
    },
    async release(installKey, holder, fence) {
      // Match on fence, not holder: a stale caller (e.g. one that stalled
      // past the TTL) whose own release arrives late must not be able to
      // release or complete a DIFFERENT, later acquisition that reclaimed
      // the same installKey+holder in the meantime.
      const existing = held.get(installKey);
      if (existing?.holder === holder && existing.fence === fence) {
        held.delete(installKey);
      }
    },
  };
}

async function defaultPromoteLock(): Promise<PromoteLockPort> {
  const { prisma } = await import("@/lib/db");
  const { Prisma } = await import("@prisma/client");
  return {
    async acquire(installKey, holder) {
      const claimedAt = new Date();
      const staleBefore = new Date(claimedAt.getTime() - PROMOTE_LOCK_TTL_MS);
      // The stored requestHash is holder+fence, not holder alone: holder is
      // actor+target only (identical across a caller's own retries), so it
      // cannot fence a stale caller's later release() against a DIFFERENT
      // acquisition that reclaimed the same installKey+holder in the
      // meantime. Only the exact holder+fence pair returned from a
      // successful acquire may release it.
      const fence = randomUUID();
      const fencedHolder = `${holder}#${fence}`;
      try {
        await prisma.idempotencyClaim.create({
          data: {
            scope: PROMOTE_LOCK_SCOPE,
            idempotencyKey: installKey,
            requestHash: fencedHolder,
            status: "CLAIMED",
            claimedAt,
          },
        });
        return { ok: true, fence };
      } catch (error) {
        const code =
          error && typeof error === "object" && "code" in error
            ? String((error as { code: unknown }).code)
            : "";
        if (code !== "P2002") throw error;
      }
      const existing = await prisma.idempotencyClaim.findUnique({
        where: {
          scope_idempotencyKey: {
            scope: PROMOTE_LOCK_SCOPE,
            idempotencyKey: installKey,
          },
        },
      });
      // A fresh CLAIMED row always refuses, even when requestHash matches
      // this call's holder: holder is actor+target only (no per-request
      // id), so two genuinely concurrent calls from the same actor and
      // target would otherwise both read the same fresh row as "mine" and
      // both proceed into the critical section. Idempotent retries are
      // handled separately via existingPromotionOutcome after a refusal.
      const updated = await prisma.idempotencyClaim.updateMany({
        where: {
          scope: PROMOTE_LOCK_SCOPE,
          idempotencyKey: installKey,
          OR: [
            { status: { in: ["FAILED", "COMPLETED"] } },
            {
              status: "CLAIMED",
              claimedAt: { lt: staleBefore },
              // COMMITTING claims are excluded from stale reclaim no matter
              // how old -- see the `renew` comment below for why.
              NOT: { requestHash: { endsWith: PROMOTE_LOCK_COMMITTING_SUFFIX } },
            },
          ],
        },
        data: {
          status: "CLAIMED",
          requestHash: fencedHolder,
          claimedAt,
          completedAt: null,
          result: Prisma.JsonNull,
          lastError: null,
          attempts: { increment: 1 },
        },
      });
      if (updated.count === 1) return { ok: true, fence };
      return { ok: false, holder: existing?.requestHash ?? null };
    },
    async renew(installKey, holder, fence) {
      // A matching requestHash is proof no one else has reclaimed this
      // installKey since our acquire. Beyond extending claimedAt, this
      // marks the claim COMMITTING (a requestHash suffix, not a schema
      // change) so the stale-reclaim query above can never touch it again.
      // An in-flight remote write (the ref PATCH) cannot itself be fenced
      // by any token, since the token check and the network call are
      // unavoidably two separate steps -- a caller could pass this exact
      // check and then still stall past any TTL before its PATCH lands,
      // letting a reclaiming caller's PATCH race it and get silently
      // overwritten. The only way to make that actually impossible (not
      // just less likely) is: once a caller reaches this point, NOTHING
      // may reclaim its lease until it explicitly releases -- a genuinely
      // crashed caller now blocks future promotes for this install until
      // an operator manually clears the stuck claim, which is the
      // deliberate tradeoff for closing the race rather than narrowing it.
      const updated = await prisma.idempotencyClaim.updateMany({
        where: {
          scope: PROMOTE_LOCK_SCOPE,
          idempotencyKey: installKey,
          requestHash: `${holder}#${fence}`,
          status: "CLAIMED",
        },
        data: {
          claimedAt: new Date(),
          requestHash: `${holder}#${fence}${PROMOTE_LOCK_COMMITTING_SUFFIX}`,
        },
      });
      return { ok: updated.count === 1 };
    },
    async release(installKey, holder, fence) {
      await prisma.idempotencyClaim.updateMany({
        where: {
          scope: PROMOTE_LOCK_SCOPE,
          idempotencyKey: installKey,
          requestHash: {
            in: [
              `${holder}#${fence}`,
              `${holder}#${fence}${PROMOTE_LOCK_COMMITTING_SUFFIX}`,
            ],
          },
          status: "CLAIMED",
        },
        data: {
          status: "COMPLETED",
          completedAt: new Date(),
          result: { released: true },
        },
      });
    },
  };
}

export { defaultPromoteLock };
