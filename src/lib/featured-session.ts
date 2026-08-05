/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

type FeaturedSession = {
  id: string;
  isFeatured: boolean;
  featuredOrder: number | null;
  sessionType: string;
  startTime: Date | string;
};

export function selectFeaturedSession<T extends FeaturedSession>(
  sessions: readonly T[]
): T | null {
  const curated = sessions
    .filter((session) => session.isFeatured)
    .toSorted((a, b) => {
      const orderA = a.featuredOrder ?? Number.MAX_SAFE_INTEGER;
      const orderB = b.featuredOrder ?? Number.MAX_SAFE_INTEGER;
      return orderA - orderB || toTimestamp(a.startTime) - toTimestamp(b.startTime);
    });

  if (curated[0]) return curated[0];

  return (
    sessions.find((session) => session.sessionType === 'KEYNOTE') ??
    sessions.find((session) => session.sessionType === 'WORKSHOP') ??
    sessions.find((session) => session.sessionType === 'TALK') ??
    sessions[0] ??
    null
  );
}

function toTimestamp(value: Date | string) {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}
