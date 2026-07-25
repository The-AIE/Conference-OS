/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * 404 hit reporting without a dedicated NotFoundHit table (#15).
 *
 * Schema is frozen for this tranche — we persist sampled hits as DomainEvent
 * rows (`http.not_found`) and surface aggregates on /organizer/health.
 * Client also emits a PostHog-compatible event name when posthog.js is present.
 */

import 'server-only';

import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import {
  aggregateNotFoundHits,
  detectNotFoundSpikes,
  hourBucketIso,
  normalizeNotFoundPath,
  NOT_FOUND_EVENT_NAME,
  NOT_FOUND_SPIKE_EVENT_NAME,
  NOT_FOUND_SPIKE_THRESHOLD,
  NOT_FOUND_SPIKE_WINDOW_MS,
  parseReferrerHost,
  shouldSampleNotFoundHit,
  type NotFoundHitPayload,
  type NotFoundSpike,
  type TopNotFoundRow,
} from '@/lib/not-found-reporting-core';

export {
  aggregateNotFoundHits,
  detectNotFoundSpikes,
  hourBucketIso,
  normalizeNotFoundPath,
  NOT_FOUND_EVENT_NAME,
  NOT_FOUND_SPIKE_EVENT_NAME,
  NOT_FOUND_SPIKE_THRESHOLD,
  NOT_FOUND_SPIKE_WINDOW_MS,
  shouldSampleNotFoundHit,
  type NotFoundHitPayload,
  type NotFoundSpike,
  type TopNotFoundRow,
} from '@/lib/not-found-reporting-core';

const log = createLogger('not-found');

export type NotFoundHitInput = {
  path: string;
  referrer?: string | null;
  userAgent?: string | null;
  eventSlug?: string | null;
};

/**
 * Persist one sampled 404 hit as a DomainEvent. Returns null when dropped
 * by the sample gate (still logs at debug).
 */
export async function recordNotFoundHit(
  input: NotFoundHitInput,
  options: {
    now?: Date;
    selfHost?: string | null;
    force?: boolean;
  } = {}
): Promise<{ id: string } | null> {
  const now = options.now ?? new Date();
  const path = normalizeNotFoundPath(input.path);
  const referrer = input.referrer?.trim().slice(0, 500) || null;
  const hourBucket = hourBucketIso(now);
  const selfHosts = new Set<string>();
  if (options.selfHost) selfHosts.add(options.selfHost.toLowerCase());

  if (
    !options.force &&
    !shouldSampleNotFoundHit(path, referrer, hourBucket, { selfHosts })
  ) {
    log.debug('404 hit dropped by sample gate', { path });
    return null;
  }

  const payload: NotFoundHitPayload = {
    path,
    referrer,
    referrerHost: parseReferrerHost(referrer),
    userAgent: input.userAgent?.slice(0, 300) || null,
    eventSlug: input.eventSlug?.slice(0, 120) || null,
    sampled: true,
    hourBucket,
  };

  log.info('404 not found', {
    path: payload.path,
    referrerHost: payload.referrerHost,
    eventSlug: payload.eventSlug,
  });

  const event = await prisma.domainEvent.create({
    data: {
      name: NOT_FOUND_EVENT_NAME,
      payload,
      actorType: 'SYSTEM',
      dispatchedAt: now,
    },
  });

  return { id: event.id };
}

export async function loadTopNotFoundHits(options: {
  since?: Date;
  limit?: number;
} = {}): Promise<TopNotFoundRow[]> {
  const since =
    options.since ?? new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const rows = await prisma.domainEvent.findMany({
    where: {
      name: NOT_FOUND_EVENT_NAME,
      createdAt: { gte: since },
    },
    orderBy: { createdAt: 'desc' },
    take: 2_000,
    select: { id: true, createdAt: true, payload: true },
  });
  return aggregateNotFoundHits(rows, { limit: options.limit });
}

/**
 * Hourly staff-facing spike check: log + DomainEvent so /organizer/health
 * and ops logs surface a bad email-blast link within an hour.
 */
export async function runNotFoundSpikeCheck(options: {
  now?: Date;
  threshold?: number;
  windowMs?: number;
} = {}): Promise<{ spikes: NotFoundSpike[]; recorded: number }> {
  const now = options.now ?? new Date();
  const windowMs = options.windowMs ?? NOT_FOUND_SPIKE_WINDOW_MS;
  const threshold = options.threshold ?? NOT_FOUND_SPIKE_THRESHOLD;
  const since = new Date(now.getTime() - windowMs);

  const rows = await prisma.domainEvent.findMany({
    where: {
      name: NOT_FOUND_EVENT_NAME,
      createdAt: { gte: since },
    },
    orderBy: { createdAt: 'desc' },
    take: 2_000,
    select: { id: true, createdAt: true, payload: true },
  });

  const spikes = detectNotFoundSpikes(rows, { threshold, windowMs });
  let recorded = 0;

  for (const spike of spikes) {
    log.warn('404 spike detected', {
      path: spike.path,
      count: spike.count,
      threshold: spike.threshold,
    });

    const hourBucket = hourBucketIso(now);
    const recentSpikes = await prisma.domainEvent.findMany({
      where: {
        name: NOT_FOUND_SPIKE_EVENT_NAME,
        createdAt: { gte: since },
      },
      take: 100,
      select: { payload: true },
    });
    const dup = recentSpikes.some((e) => {
      if (!e.payload || typeof e.payload !== 'object') return false;
      const p = e.payload as { path?: string; hourBucket?: string };
      return p.path === spike.path && p.hourBucket === hourBucket;
    });

    if (dup) continue;

    await prisma.domainEvent.create({
      data: {
        name: NOT_FOUND_SPIKE_EVENT_NAME,
        payload: {
          path: spike.path,
          count: spike.count,
          threshold: spike.threshold,
          windowMs: spike.windowMs,
          hourBucket,
          at: now.toISOString(),
        },
        actorType: 'SYSTEM',
        dispatchedAt: now,
      },
    });
    recorded += 1;
  }

  return { spikes, recorded };
}

export async function loadRecentNotFoundSpikes(options: {
  since?: Date;
  limit?: number;
} = {}): Promise<
  Array<{ path: string; count: number; at: string; threshold: number }>
> {
  const since =
    options.since ?? new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const rows = await prisma.domainEvent.findMany({
    where: {
      name: NOT_FOUND_SPIKE_EVENT_NAME,
      createdAt: { gte: since },
    },
    orderBy: { createdAt: 'desc' },
    take: options.limit ?? 20,
    select: { createdAt: true, payload: true },
  });

  return rows
    .map((row) => {
      const p = (row.payload ?? {}) as Record<string, unknown>;
      if (typeof p.path !== 'string') return null;
      return {
        path: p.path,
        count: typeof p.count === 'number' ? p.count : 0,
        threshold: typeof p.threshold === 'number' ? p.threshold : 0,
        at: row.createdAt.toISOString(),
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));
}
