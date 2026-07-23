/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Ranking for sitewide search (#12). Lower is better:
 * 0 = exact match, 1 = starts-with, 2 = contains.
 * Pure helpers — no Prisma, no side effects.
 */

export type MatchRank = 0 | 1 | 2;

export const MATCH_RANK = {
  exact: 0 as const,
  startsWith: 1 as const,
  contains: 2 as const,
};

/** Normalize free-text query: trim, collapse whitespace, lower-case. */
export function normalizeSearchQuery(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Minimum characters before we hit the database (avoid full-table scans). */
export const MIN_SEARCH_QUERY_LENGTH = 2;

/** Default per-type cap for result groups. */
export const DEFAULT_SEARCH_LIMIT = 20;

/**
 * Rank a single haystack against a normalized needle.
 * Returns null when there is no case-insensitive contains match.
 */
export function rankMatch(
  haystack: string | null | undefined,
  needleNormalized: string
): MatchRank | null {
  if (!needleNormalized || !haystack) return null;
  const h = haystack.trim().toLowerCase();
  if (!h) return null;
  if (h === needleNormalized) return MATCH_RANK.exact;
  if (h.startsWith(needleNormalized)) return MATCH_RANK.startsWith;
  if (h.includes(needleNormalized)) return MATCH_RANK.contains;
  return null;
}

/**
 * Best (lowest) rank across several candidate fields for one entity.
 * Returns null when none match.
 */
export function bestFieldRank(
  fields: Array<string | null | undefined>,
  needleNormalized: string
): MatchRank | null {
  let best: MatchRank | null = null;
  for (const field of fields) {
    const rank = rankMatch(field, needleNormalized);
    if (rank === null) continue;
    if (best === null || rank < best) best = rank;
  }
  return best;
}

export interface RankableItem {
  rank: number;
  /** Optional secondary sort key (title/name). */
  label?: string;
}

/**
 * Sort by rank ascending, then label A–Z, then slice to limit.
 * Stable for equal rank+label by preserving relative order of equals via sort stability.
 */
export function rankAndLimit<T extends RankableItem>(
  items: T[],
  limit: number = DEFAULT_SEARCH_LIMIT
): T[] {
  const capped = Math.max(0, Math.floor(limit));
  if (capped === 0 || items.length === 0) return [];

  return [...items]
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      const la = (a.label ?? "").toLowerCase();
      const lb = (b.label ?? "").toLowerCase();
      if (la < lb) return -1;
      if (la > lb) return 1;
      return 0;
    })
    .slice(0, capped);
}
