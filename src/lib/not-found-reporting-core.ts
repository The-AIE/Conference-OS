/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure 404 sampling + aggregation helpers (#15). No Prisma / server-only.
 */

export const NOT_FOUND_EVENT_NAME = 'http.not_found';
export const NOT_FOUND_SPIKE_EVENT_NAME = 'http.not_found.spike';

/** Default: alert when one path sees this many sampled hits in the window. */
export const NOT_FOUND_SPIKE_THRESHOLD = 15;
export const NOT_FOUND_SPIKE_WINDOW_MS = 60 * 60 * 1000;

export type NotFoundHitPayload = {
  path: string;
  referrer: string | null;
  referrerHost: string | null;
  userAgent: string | null;
  eventSlug: string | null;
  sampled: true;
  hourBucket: string;
};

export type TopNotFoundRow = {
  path: string;
  count: number;
  referrers: Array<{ referrer: string; count: number }>;
  lastSeenAt: string;
};

export type NotFoundSpike = {
  path: string;
  count: number;
  threshold: number;
  windowMs: number;
};

export type DomainEventRow = {
  id: string;
  createdAt: Date;
  payload: unknown;
};

/**
 * Deterministic sample gate: always keep external-referrer hits (broken
 * inbound links matter most); otherwise keep ~25% of same-origin/empty
 * referrer noise via path+hour hash.
 */
export function shouldSampleNotFoundHit(
  path: string,
  referrer: string | null | undefined,
  hourBucket: string,
  opts: { selfHosts?: Set<string> } = {}
): boolean {
  const ref = (referrer ?? '').trim();
  if (ref) {
    try {
      const host = new URL(ref).host.toLowerCase();
      const self = opts.selfHosts;
      if (!self || !self.has(host)) {
        return true;
      }
    } catch {
      return true;
    }
  }

  const key = `${normalizeNotFoundPath(path)}|${hourBucket}`;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 4 === 0;
}

export function normalizeNotFoundPath(path: string): string {
  let p = (path || '/').split(/[?#]/, 1)[0] || '/';
  if (!p.startsWith('/')) p = `/${p}`;
  p = p.replace(/\/+/g, '/');
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p.slice(0, 300);
}

export function hourBucketIso(now: Date = new Date()): string {
  const d = new Date(now);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

export function parseReferrerHost(
  referrer: string | null | undefined
): string | null {
  if (!referrer?.trim()) return null;
  try {
    return new URL(referrer).host.slice(0, 200) || null;
  } catch {
    return null;
  }
}

function readPayload(row: DomainEventRow): NotFoundHitPayload | null {
  if (!row.payload || typeof row.payload !== 'object') return null;
  const p = row.payload as Record<string, unknown>;
  if (typeof p.path !== 'string' || !p.path) return null;
  return {
    path: p.path,
    referrer: typeof p.referrer === 'string' ? p.referrer : null,
    referrerHost:
      typeof p.referrerHost === 'string' ? p.referrerHost : null,
    userAgent: typeof p.userAgent === 'string' ? p.userAgent : null,
    eventSlug: typeof p.eventSlug === 'string' ? p.eventSlug : null,
    sampled: true,
    hourBucket: typeof p.hourBucket === 'string' ? p.hourBucket : '',
  };
}

/**
 * Aggregate recent 404 DomainEvents into top paths with referrer breakdown.
 */
export function aggregateNotFoundHits(
  rows: DomainEventRow[],
  options: { limit?: number } = {}
): TopNotFoundRow[] {
  const limit = options.limit ?? 25;
  const byPath = new Map<
    string,
    {
      count: number;
      referrers: Map<string, number>;
      lastSeenAt: Date;
    }
  >();

  for (const row of rows) {
    const payload = readPayload(row);
    if (!payload) continue;
    let entry = byPath.get(payload.path);
    if (!entry) {
      entry = {
        count: 0,
        referrers: new Map(),
        lastSeenAt: row.createdAt,
      };
      byPath.set(payload.path, entry);
    }
    entry.count += 1;
    if (row.createdAt > entry.lastSeenAt) entry.lastSeenAt = row.createdAt;
    const refKey =
      payload.referrerHost ||
      (payload.referrer ? payload.referrer.slice(0, 120) : '(direct)');
    entry.referrers.set(refKey, (entry.referrers.get(refKey) ?? 0) + 1);
  }

  return [...byPath.entries()]
    .map(([path, entry]) => ({
      path,
      count: entry.count,
      lastSeenAt: entry.lastSeenAt.toISOString(),
      referrers: [...entry.referrers.entries()]
        .map(([referrer, count]) => ({ referrer, count }))
        .sort((a, b) => b.count - a.count || a.referrer.localeCompare(b.referrer))
        .slice(0, 5),
    }))
    .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
    .slice(0, limit);
}

/**
 * Detect paths that exceeded the spike threshold in the given event set.
 */
export function detectNotFoundSpikes(
  rows: DomainEventRow[],
  options: {
    threshold?: number;
    windowMs?: number;
  } = {}
): NotFoundSpike[] {
  const threshold = options.threshold ?? NOT_FOUND_SPIKE_THRESHOLD;
  const windowMs = options.windowMs ?? NOT_FOUND_SPIKE_WINDOW_MS;
  const aggregated = aggregateNotFoundHits(rows, { limit: 100 });
  return aggregated
    .filter((row) => row.count >= threshold)
    .map((row) => ({
      path: row.path,
      count: row.count,
      threshold,
      windowMs,
    }));
}
