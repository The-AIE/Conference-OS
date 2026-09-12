/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Verified-email helpers for the identity actor (#2001).
 *
 * Provider-neutral and dependency-free so identity adapters, claim helpers,
 * pages, and unit tests share one normalization rule: trimmed, lowercased,
 * de-duplicated, first occurrence wins the order.
 */

/** The actor fields that carry verified email addresses. */
export type VerifiedEmailSource = {
  /** Verified primary email (already verified-only in every adapter). */
  email?: string | null;
  /** Every verified email on the account, normalized. */
  verifiedEmails?: readonly string[] | null;
};

/** Trim and lowercase one address; null when it is empty or not an email. */
export function normalizeEmailAddress(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 && normalized.includes("@") ? normalized : null;
}

/** Normalize and de-duplicate a list of addresses the caller already verified. */
export function normalizeVerifiedEmails(
  values: Iterable<string | null | undefined>,
): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    const normalized = normalizeEmailAddress(value);
    if (normalized) seen.add(normalized);
  }
  return [...seen];
}

/**
 * Every verified email on an actor, primary first. Reads both fields so actor
 * doubles that only set the primary `email` keep working.
 */
export function actorVerifiedEmails(
  actor: VerifiedEmailSource | null | undefined,
): string[] {
  if (!actor) return [];
  return normalizeVerifiedEmails([
    actor.email ?? undefined,
    ...(actor.verifiedEmails ?? []),
  ]);
}

// Matching stored rows against these addresses lives in
// verified-email-match.ts: a literal, parameterized equality. Never use
// Prisma's case-insensitive `equals` mode for it — that compiles to ILIKE,
// where `_` and `%` in an address are wildcards.
