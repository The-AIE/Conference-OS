/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';

import { loadAudienceBandData } from '@/components/homepage/audience-band';
import { loadNextUpData } from '@/components/homepage/next-up';
import { loadProgramDaysData } from '@/components/homepage/program-days';
import { loadSessionLibraryData } from '@/components/homepage/session-library';
import { loadSpeakersData } from '@/components/homepage/speakers';
import { loadTicketsData } from '@/components/homepage/tickets';
import { loadTrackRecordData } from '@/components/homepage/track-record';
import { loadTracksData } from '@/components/homepage/tracks';
import { loadTestimonialsData } from '@/lib/homepage-testimonials';
import {
  RENDERABLE_SECTION_TYPES,
  type RenderableSectionType,
} from '@/lib/homepage-compose';
import type { ResolvedSection } from '@/lib/homepage-sections';
import { createLogger } from '@/lib/logger';

const log = createLogger('lib-homepage-section-data');

/**
 * Section-specific data packets augment this interface as they land. The
 * index signature keeps the empty foundation useful while preserving a
 * declaration-merging seam for typed renderer data.
 */
export interface SectionData {
  [key: string]: unknown;
}

export interface SectionDataLoaderArgs {
  defaultPreview?: boolean;
  orgId: string | null;
  featuredEventId: string | null;
}

export type SectionDataLoader = (
  args: SectionDataLoaderArgs,
  configs?: readonly Record<string, unknown>[],
) => Promise<Partial<SectionData>>;

export type SectionDataLoaders = Readonly<
  Partial<Record<RenderableSectionType, SectionDataLoader>>
>;

/** Registered server-side section loaders. */
export const SECTION_DATA_LOADERS: SectionDataLoaders = Object.freeze(
  Object.assign(Object.create(null) as SectionDataLoaders, {
    TRACKS: loadTracksData,
    PROGRAM_DAYS: loadProgramDaysData,
    SESSION_LIBRARY: loadSessionLibraryData,
    AUDIENCE_BAND: loadAudienceBandData,
    TESTIMONIALS: loadTestimonialsData,
    TICKETS: loadTicketsData,
    TRACK_RECORD: loadTrackRecordData,
    SPEAKERS: loadSpeakersData,
    NEXT_UP: loadNextUpData,
  }),
);

type HomepagePlan = ReadonlyArray<
  Pick<ResolvedSection, 'type'> & Partial<Pick<ResolvedSection, 'config' | 'isDefault'>>
>;

const RENDERABLE_TYPES: ReadonlySet<string> = new Set(
  RENDERABLE_SECTION_TYPES,
);
const DANGEROUS_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'prototype',
  'constructor',
]);

function logLoaderFailure(type: RenderableSectionType): void {
  log.warn('homepage section loader failed', { sectionType: type });
}

function logInvalidResult(type: RenderableSectionType): void {
  log.warn('homepage section loader result rejected', { sectionType: type });
}

function logCollision(
  type: RenderableSectionType,
  conflictingKeys: readonly string[],
): void {
  log.warn('homepage section loader key collision', {
    sectionType: type,
    conflictingKeys,
  });
}

/**
 * Copy a loader result completely before the aggregate is touched. Every
 * reflective operation is contained by the caller, so a proxy trap or getter
 * can invalidate this whole packet but cannot leak an exception or leave a
 * partial merge behind.
 */
function stageResult(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const prototype = Reflect.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;

  const staged = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
    if (!descriptor) return null;
    if (!descriptor.enumerable) continue;
    if (typeof key !== 'string' || DANGEROUS_KEYS.has(key)) return null;

    Object.defineProperty(staged, key, {
      configurable: true,
      enumerable: true,
      value: Reflect.get(value, key),
      writable: true,
    });
  }
  return staged;
}

/**
 * Run each registered loader represented in the renderable plan once. The
 * loader also receives every configured row for its type, in plan order, so a
 * config-backed loader can remain one invocation per type without reaching
 * outside the effective plan. Calls begin in first-plan-appearance order;
 * Promise.allSettled then lets their I/O overlap while preserving that same
 * order for validation and merging.
 */
export async function loadHomepageSectionData(
  plan: HomepagePlan,
  args: SectionDataLoaderArgs,
  loaders: SectionDataLoaders = SECTION_DATA_LOADERS,
): Promise<Readonly<SectionData>> {
  // A single EXISTS probe prevents three empty default loaders; saved layouts keep their explicit reads.
  const defaults = plan.filter(entry => entry.isDefault && ['TRACKS', 'PROGRAM_DAYS', 'TESTIMONIALS'].includes(entry.type));
  const [available] = defaults.length ? await prisma.$queryRaw<Record<string, boolean>[]>(Prisma.sql`
    WITH events AS NOT MATERIALIZED (SELECT id, "scheduleStatus" FROM "Event" WHERE status IN ('PUBLISHED', 'COMPLETED') AND (visibility IS NULL OR visibility = 'PUBLIC'))
    SELECT EXISTS (SELECT 1 FROM "Track" t JOIN events e ON e.id = t."eventId" WHERE e.id = ${args.featuredEventId} AND t.listed AND e."scheduleStatus" IS DISTINCT FROM 'DRAFT') AS "TRACKS",
      EXISTS (SELECT 1 FROM "EventDay" d JOIN events e ON e.id = d."eventId" WHERE e.id = ${args.featuredEventId} AND e."scheduleStatus" IS DISTINCT FROM 'DRAFT') AS "PROGRAM_DAYS",
      EXISTS (SELECT 1 FROM "EventTestimonial" t JOIN events e ON e.id = t."eventId" WHERE ${Boolean(args.orgId)} AND t.status = 'APPROVED' AND t."isHighlighted" AND t."consentedAt" IS NOT NULL) AS "TESTIMONIALS"
  `).catch(() => { log.warn('default homepage availability unavailable'); return []; }) : [];
  const seen = new Set<string>();
  const invocations: Array<{
    type: RenderableSectionType;
    promise: Promise<Partial<SectionData>>;
  }> = [];

  for (const entry of plan) {
    const { type } = entry;
    if (defaults.includes(entry) && !available?.[type]) continue;
    if (seen.has(type)) continue;
    seen.add(type);
    if (!RENDERABLE_TYPES.has(type)) continue;

    let candidate: unknown;
    try {
      if (!Object.prototype.hasOwnProperty.call(loaders, type)) continue;
      candidate = Reflect.get(loaders, type);
    } catch {
      logLoaderFailure(type as RenderableSectionType);
      continue;
    }
    if (typeof candidate !== 'function') {
      logLoaderFailure(type as RenderableSectionType);
      continue;
    }

    const loader = candidate as SectionDataLoader;
    const configs = Object.freeze(
      plan.flatMap((planned) => {
        if (planned.type !== type || !planned.config) return [];
        return [planned.config];
      }),
    );
    let promise: Promise<Partial<SectionData>>;
    try {
      promise = Promise.resolve(loader(entry.isDefault ? { ...args, defaultPreview: true } : args, configs));
    } catch {
      promise = Promise.reject();
    }
    invocations.push({ type: type as RenderableSectionType, promise });
  }

  const outcomes = await Promise.allSettled(
    invocations.map(({ promise }) => promise),
  );
  const aggregate = Object.create(null) as SectionData;

  for (let index = 0; index < outcomes.length; index += 1) {
    const outcome = outcomes[index];
    const { type } = invocations[index];
    if (outcome.status === 'rejected') {
      logLoaderFailure(type);
      continue;
    }

    let staged: Record<string, unknown> | null;
    try {
      staged = stageResult(outcome.value);
    } catch {
      staged = null;
    }
    if (!staged) {
      logInvalidResult(type);
      continue;
    }

    const conflictingKeys = Object.keys(staged)
      .filter((key) => Object.prototype.hasOwnProperty.call(aggregate, key))
      .sort();
    if (conflictingKeys.length > 0) {
      logCollision(type, conflictingKeys);
      continue;
    }

    for (const key of Object.keys(staged)) {
      Object.defineProperty(aggregate, key, {
        configurable: true,
        enumerable: true,
        value: staged[key],
        writable: true,
      });
    }
  }

  return Object.freeze(aggregate);
}
