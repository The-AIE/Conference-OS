/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for #139 sponsor comp-ticket allotment, claim tokens, and
 * claimed/remaining math. Free of Prisma so unit tests do not need a database.
 *
 * Allotment source of truth (no schema change):
 *   - Default: SponsorTier.ticketsIncluded
 *   - Override: EventSponsor.customBenefits JSON key `compTicketAllotment`
 */

import { createHash, randomBytes } from "node:crypto";

export type CompTicketLifecycleStatus =
  | "ALLOCATED"
  | "SENT"
  | "CLAIMED"
  | "REVOKED";

/** Key stored inside EventSponsor.customBenefits for per-sponsor override. */
export const COMP_ALLOTMENT_OVERRIDE_KEY = "compTicketAllotment" as const;

const CLAIM_TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export function hashCompClaimToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function isCompClaimTokenShape(token: string): boolean {
  return CLAIM_TOKEN_SHAPE.test(token);
}

/**
 * Issue a one-time claim token. Caller stores only the hash; raw token is
 * returned once for the claim URL.
 */
export function issueCompClaimToken(opts?: {
  expiresAt?: Date | null;
  now?: Date;
}): { token: string; tokenHash: string; expiresAt: Date | null } {
  const token = randomBytes(32).toString("base64url");
  return {
    token,
    tokenHash: hashCompClaimToken(token),
    expiresAt: opts?.expiresAt ?? null,
  };
}

/**
 * Build (or merge into) customBenefits JSON with an allotment override.
 * Pass `null`/`undefined` to clear the override while preserving other keys.
 */
export function mergeCompAllotmentOverride(
  existing: unknown,
  allotment: number | null | undefined
): Record<string, unknown> | null {
  const base =
    existing && typeof existing === "object" && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};

  if (allotment == null) {
    delete base[COMP_ALLOTMENT_OVERRIDE_KEY];
  } else {
    const n = Math.max(0, Math.floor(allotment));
    base[COMP_ALLOTMENT_OVERRIDE_KEY] = n;
  }

  return Object.keys(base).length === 0 ? null : base;
}

/**
 * Read override from customBenefits. Returns null when unset (use tier default).
 */
export function readCompAllotmentOverride(customBenefits: unknown): number | null {
  if (!customBenefits || typeof customBenefits !== "object" || Array.isArray(customBenefits)) {
    return null;
  }
  const raw = (customBenefits as Record<string, unknown>)[COMP_ALLOTMENT_OVERRIDE_KEY];
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  return Math.max(0, Math.floor(raw));
}

/**
 * Effective allotment for one EventSponsor: override wins, else tier.ticketsIncluded.
 */
export function resolveCompAllotment(input: {
  tierTicketsIncluded: number;
  customBenefits?: unknown;
}): number {
  const override = readCompAllotmentOverride(input.customBenefits);
  if (override != null) return override;
  return Math.max(0, Math.floor(input.tierTicketsIncluded ?? 0));
}

export type CompSeatCountInput = {
  status: CompTicketLifecycleStatus | string;
};

/**
 * Inventory math for non-revoked seats vs allotment.
 * - used = ALLOCATED + SENT + CLAIMED (revoked free a seat back into remaining)
 * - claimed = CLAIMED only
 * - open = ALLOCATED + SENT
 * - remaining = max(0, allotment - used)
 */
export function computeCompAllotmentUsage(
  allotment: number,
  seats: CompSeatCountInput[]
): {
  allotment: number;
  used: number;
  claimed: number;
  open: number;
  revoked: number;
  remaining: number;
  canAllocate: (count: number) => boolean;
  summaryLabel: string;
} {
  const cap = Math.max(0, Math.floor(allotment));
  let claimed = 0;
  let open = 0;
  let revoked = 0;
  for (const seat of seats) {
    if (seat.status === "REVOKED") {
      revoked += 1;
    } else if (seat.status === "CLAIMED") {
      claimed += 1;
    } else if (seat.status === "ALLOCATED" || seat.status === "SENT") {
      open += 1;
    } else {
      // Unknown status — treat as occupying inventory.
      open += 1;
    }
  }
  const used = claimed + open;
  const remaining = Math.max(0, cap - used);
  return {
    allotment: cap,
    used,
    claimed,
    open,
    revoked,
    remaining,
    canAllocate: (count: number) => {
      const n = Math.floor(count);
      return n > 0 && n <= remaining;
    },
    summaryLabel:
      cap === 0 && used === 0
        ? "No comp allotment"
        : `${claimed} claimed · ${remaining} of ${cap} remaining`,
  };
}

/**
 * Validate whether a stored seat may still be claimed (pure status/expiry checks).
 * Returns null when claimable, else a human error string.
 */
export function compClaimUnavailableReason(input: {
  status: CompTicketLifecycleStatus | string;
  claimTokenExpiresAt: Date | string | null;
  eventSlug: string;
  expectedEventSlug: string;
  now?: Date;
}): string | null {
  if (input.eventSlug !== input.expectedEventSlug) {
    return "This claim link is not valid for this event.";
  }
  if (input.status === "CLAIMED") {
    return "This complimentary pass has already been claimed.";
  }
  if (input.status === "REVOKED") {
    return "This claim link was revoked.";
  }
  if (input.status !== "ALLOCATED" && input.status !== "SENT") {
    return "This claim link is not available.";
  }
  if (input.claimTokenExpiresAt) {
    const expires =
      input.claimTokenExpiresAt instanceof Date
        ? input.claimTokenExpiresAt
        : new Date(input.claimTokenExpiresAt);
    const now = input.now ?? new Date();
    if (expires.getTime() <= now.getTime()) {
      return "This claim link has expired.";
    }
  }
  return null;
}

export function buildCompClaimPath(eventSlug: string, rawToken: string): string {
  return `/events/${eventSlug}/sponsor-claim/${rawToken}`;
}

export function buildCompClaimUrl(eventSlug: string, rawToken: string, appUrl?: string): string {
  const base = (appUrl || process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(
    /\/$/,
    ""
  );
  return `${base}${buildCompClaimPath(eventSlug, rawToken)}`;
}
