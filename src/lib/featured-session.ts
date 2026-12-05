/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

type FeaturedSession = {
  id: string;
  isFeatured: boolean;
  featuredOrder: number | null;
  sessionType: string;
  startTime: Date | string;
};

/** Select curated featured sessions in featuredOrder, then startTime order for the keynotes section. */
export function selectFeaturedSessions<T extends FeaturedSession>(
  sessions: readonly T[]
): T[] {
  return sessions
    .filter((session) => session.isFeatured)
    .toSorted((a, b) => {
      const orderA = a.featuredOrder ?? Number.MAX_SAFE_INTEGER;
      const orderB = b.featuredOrder ?? Number.MAX_SAFE_INTEGER;
      return (
        orderA - orderB ||
        toTimestamp(a.startTime) - toTimestamp(b.startTime) ||
        a.id.localeCompare(b.id)
      );
    });
}

export function selectFeaturedSession<T extends FeaturedSession>(
  sessions: readonly T[]
): T | null {
  const curated = selectFeaturedSessions(sessions);

  if (curated[0]) return curated[0];

  return (
    sessions.find((session) => session.sessionType === 'KEYNOTE') ??
    sessions.find((session) => session.sessionType === 'WORKSHOP') ??
    sessions.find((session) => session.sessionType === 'TALK') ??
    sessions[0] ??
    null
  );
}

/**
 * Prefer a highlight clip, then a recording URL. Return null for a placeholder when neither exists
 * instead of inventing a destination.
 */
export function resolveHighlightVideoUrl(session: {
  highlightVideoUrl?: string | null;
  recordingUrl?: string | null;
}): string | null {
  const highlight = session.highlightVideoUrl?.trim();
  if (highlight) return highlight;
  const recording = session.recordingUrl?.trim();
  if (recording) return recording;
  return null;
}

function toTimestamp(value: Date | string) {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}
