/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Scheduled outbound link check orchestration (#14).
 * Loads inventory from Prisma, probes with concurrency + rate limiting,
 * persists failures + run summary as DomainEvents (no schema change).
 */

import 'server-only';

import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import { buildOutboundLinkInventory } from './inventory';
import { probeHttpUrl, type ProbeHttpUrlOptions } from './probe';
import {
  LINK_CHECK_FAILURE_EVENT,
  LINK_CHECK_RUN_EVENT,
  type LinkCheckFailurePayload,
  type LinkCheckRunPayload,
  type OutboundLinkRef,
} from './types';

const log = createLogger('link-check');

export const DEFAULT_LINK_CHECK_CONCURRENCY = 4;
export const DEFAULT_LINK_CHECK_DELAY_MS = 100;
/** Hard cap per run so a giant archive cannot runaway. */
export const DEFAULT_LINK_CHECK_MAX_URLS = 500;

export type RunOutboundLinkCheckOptions = {
  eventId?: string | null;
  concurrency?: number;
  delayMs?: number;
  maxUrls?: number;
  probe?: ProbeHttpUrlOptions;
  now?: () => Date;
};

export type OutboundLinkCheckResult = {
  total: number;
  checked: number;
  failures: number;
  skipped: number;
  failureIds: string[];
  runEventId: string;
};

function isHttpUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Load outbound URLs for one event (or all events when eventId omitted).
 */
export async function loadOutboundLinkInventory(options: {
  eventId?: string | null;
  maxUrls?: number;
} = {}): Promise<OutboundLinkRef[]> {
  const eventWhere = options.eventId ? { id: options.eventId } : undefined;
  const maxUrls = options.maxUrls ?? DEFAULT_LINK_CHECK_MAX_URLS;

  const [events, sponsors, sessions, cfpSubmissions, boothOffers] =
    await Promise.all([
      prisma.event.findMany({
        where: eventWhere,
        select: {
          id: true,
          slug: true,
          name: true,
          websiteUrl: true,
        },
        take: 200,
      }),
      // Includes community-partner sponsors (tier composite — website on Sponsor).
      prisma.sponsor.findMany({
        where: options.eventId
          ? { events: { some: { eventId: options.eventId } } }
          : undefined,
        select: {
          id: true,
          companyName: true,
          website: true,
          linkedinUrl: true,
          events: {
            where: options.eventId ? { eventId: options.eventId } : undefined,
            select: { eventId: true, event: { select: { slug: true } } },
            take: 5,
          },
        },
        take: 500,
      }),
      prisma.session.findMany({
        where: eventWhere ? { eventId: options.eventId! } : undefined,
        select: {
          id: true,
          title: true,
          eventId: true,
          event: { select: { slug: true } },
          slidesUrl: true,
          recordingUrl: true,
          speakerLinkedin: true,
          speakers: {
            select: { id: true, name: true, linkedinUrl: true },
          },
          virtualSession: {
            select: { recordingUrl: true, registrationUrl: true },
          },
        },
        take: 2_000,
      }),
      prisma.cfpSubmission.findMany({
        where: eventWhere ? { eventId: options.eventId! } : undefined,
        select: {
          id: true,
          firstName: true,
          lastName: true,
          eventId: true,
          event: { select: { slug: true } },
          websiteUrl: true,
          slidesUrl: true,
          linkedinUrl: true,
          youtubeUrl: true,
        },
        take: 2_000,
      }),
      prisma.virtualBoothOffer.findMany({
        where: options.eventId
          ? {
              booth: {
                eventSponsor: { eventId: options.eventId },
              },
            }
          : undefined,
        select: {
          id: true,
          title: true,
          url: true,
          booth: {
            select: {
              eventSponsor: {
                select: {
                  eventId: true,
                  event: { select: { slug: true } },
                  sponsor: { select: { companyName: true } },
                },
              },
            },
          },
        },
        take: 500,
      }),
    ]);

  const inventory = buildOutboundLinkInventory({
    events,
    sponsors,
    sessions,
    cfpSubmissions,
    boothOffers,
  }).filter((ref) => isHttpUrl(ref.url));

  return inventory.slice(0, maxUrls);
}

async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;

  async function runWorker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, Math.max(1, items.length)) },
    () => runWorker()
  );
  await Promise.all(workers);
  return results;
}

/**
 * Run a full outbound link check and persist DomainEvent records.
 */
export async function runOutboundLinkCheck(
  options: RunOutboundLinkCheckOptions = {}
): Promise<OutboundLinkCheckResult> {
  const nowFn = options.now ?? (() => new Date());
  const startedAt = nowFn();
  const concurrency = options.concurrency ?? DEFAULT_LINK_CHECK_CONCURRENCY;
  const delayMs = options.delayMs ?? DEFAULT_LINK_CHECK_DELAY_MS;
  const maxUrls = options.maxUrls ?? DEFAULT_LINK_CHECK_MAX_URLS;

  const inventory = await loadOutboundLinkInventory({
    eventId: options.eventId,
    maxUrls,
  });

  let checked = 0;
  let failures = 0;
  let skipped = 0;
  const failureIds: string[] = [];

  await mapPool(inventory, concurrency, async (ref) => {
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }

    // Skip non-browser schemes already filtered; double-check empty.
    if (!ref.url) {
      skipped += 1;
      return;
    }

    const result = await probeHttpUrl(ref.url, options.probe);
    checked += 1;

    if (result.ok) return;

    failures += 1;
    const payload: LinkCheckFailurePayload = {
      url: ref.url,
      source: ref.source,
      eventId: ref.eventId,
      eventSlug: ref.eventSlug,
      label: ref.label,
      editHref: ref.editHref,
      entityId: ref.entityId,
      status: result.status,
      error: result.error,
      finalUrl: result.finalUrl,
      checkedAt: nowFn().toISOString(),
    };

    log.warn('Outbound link check failed', {
      url: payload.url,
      source: payload.source,
      status: payload.status,
      error: payload.error,
      eventSlug: payload.eventSlug,
    });

    const row = await prisma.domainEvent.create({
      data: {
        name: LINK_CHECK_FAILURE_EVENT,
        eventId: ref.eventId,
        payload,
        actorType: 'SYSTEM',
        dispatchedAt: nowFn(),
      },
    });
    failureIds.push(row.id);
  });

  const finishedAt = nowFn();
  const runPayload: LinkCheckRunPayload = {
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    total: inventory.length,
    checked,
    failures,
    skipped,
    eventId: options.eventId ?? null,
  };

  const runEvent = await prisma.domainEvent.create({
    data: {
      name: LINK_CHECK_RUN_EVENT,
      eventId: options.eventId ?? null,
      payload: runPayload,
      actorType: 'SYSTEM',
      dispatchedAt: finishedAt,
    },
  });

  log.info('Outbound link check complete', {
    total: runPayload.total,
    checked: runPayload.checked,
    failures: runPayload.failures,
  });

  return {
    total: inventory.length,
    checked,
    failures,
    skipped,
    failureIds,
    runEventId: runEvent.id,
  };
}

/**
 * Load recent failure DomainEvents for organizer UI / reports.
 */
export async function loadRecentLinkCheckFailures(options: {
  eventId?: string | null;
  since?: Date;
  limit?: number;
} = {}): Promise<LinkCheckFailurePayload[]> {
  const since =
    options.since ?? new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
  const rows = await prisma.domainEvent.findMany({
    where: {
      name: LINK_CHECK_FAILURE_EVENT,
      createdAt: { gte: since },
      ...(options.eventId ? { eventId: options.eventId } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: options.limit ?? 200,
    select: { payload: true },
  });

  return rows
    .map((row) => {
      const p = row.payload as Partial<LinkCheckFailurePayload> | null;
      if (!p || typeof p.url !== 'string') return null;
      return {
        url: p.url,
        source: (p.source ?? 'session.slidesUrl') as LinkCheckFailurePayload['source'],
        eventId: p.eventId ?? null,
        eventSlug: p.eventSlug ?? null,
        label: typeof p.label === 'string' ? p.label : p.url,
        editHref: p.editHref ?? null,
        entityId: typeof p.entityId === 'string' ? p.entityId : '',
        status: typeof p.status === 'number' ? p.status : null,
        error: typeof p.error === 'string' ? p.error : null,
        finalUrl: p.finalUrl ?? null,
        checkedAt:
          typeof p.checkedAt === 'string'
            ? p.checkedAt
            : new Date(0).toISOString(),
      } satisfies LinkCheckFailurePayload;
    })
    .filter((x): x is LinkCheckFailurePayload => Boolean(x));
}

export async function loadLatestLinkCheckRun(options: {
  eventId?: string | null;
} = {}): Promise<LinkCheckRunPayload | null> {
  const row = await prisma.domainEvent.findFirst({
    where: {
      name: LINK_CHECK_RUN_EVENT,
      ...(options.eventId ? { eventId: options.eventId } : {}),
    },
    orderBy: { createdAt: 'desc' },
    select: { payload: true },
  });
  if (!row?.payload || typeof row.payload !== 'object') return null;
  return row.payload as LinkCheckRunPayload;
}
