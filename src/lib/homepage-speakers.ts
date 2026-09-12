/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { isSchedulePublished } from '@/lib/schedule-visibility';
import { normalizeSpeakerBlurb } from '@/lib/speaker-blurb';
import { strictSpeakerNameKey } from '@/lib/speaker-display';
import { speakerSessionHref } from '@/lib/speaker-session-href';
import type { PastSpeaker } from '@/components/past-speakers';

export const MAX_HOMEPAGE_FLIP_SPEAKERS = 13;
/** Wall tiles per event year, and the default `limit`. */
export const MAX_SPEAKER_WALL_LIMIT = 24;
/** Event years the wall reads; bounds the loader packet with the limit. */
export const MAX_SPEAKER_WALL_YEARS = 4;
const MAX_SPEAKER_WALL_TILES = MAX_SPEAKER_WALL_LIMIT * MAX_SPEAKER_WALL_YEARS;

export type SpeakersConfig =
  | { style: 'grid' | 'flip' }
  | { style: 'wall'; limit: number; yearFilter: boolean };

export interface HomepageWallSpeaker {
  name: string;
  company: string | null;
  photo: string;
  /** Null while the event's schedule is a draft; that also withholds the link. */
  talkTitle: string | null;
  talkHref: string | null;
  year: number;
  /** Index in the organizer's featuredSpeakerNames; null for alphabetical fill. */
  curatedRank: number | null;
}

/** The session projection the wall reads (a subset of PastSpeakerSessionRow). */
export interface SpeakerWallSourceRow {
  id: string;
  title?: string | null;
  speakerName: string | null;
  speakerCompany: string | null;
  speakerPhoto: string | null;
  event: { slug: string; scheduleStatus?: 'DRAFT' | 'PUBLISHED' | null } | null;
}

export interface HomepageFlipSpeaker {
  name: string;
  title: string;
  /** Stored employer, shown under the title on the card face. */
  company: string | null;
  blurb: string | null;
  photo: string | null;
  /** Title of the talk the flipped face links to. */
  talkTitle: string | null;
  /** Schedule deep link for that talk; null when it cannot be built safely. */
  talkHref: string | null;
}

export type HomepageGridSpeaker = PastSpeaker;

interface NormalizedFlipSpeakerSource {
  name: string;
  title: string | null;
  company: string | null;
  blurb: string | null;
  photo: string | null;
  eventSlug: string | null;
  sessionId: string | null;
  talkTitle: string | null;
}

const MISSING = Symbol('missing-speaker-field');

/** Event slugs are lowercase kebab-case; anything else never becomes a path. */
const SAFE_EVENT_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
/** Session ids are cuid-style tokens; anything else never becomes a fragment. */
const SAFE_SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/u;

/**
 * The public schedule mounts a stable `#session-<id>` target for every
 * session (ScheduleDeepLinkTargets). Built with the shared helper the speaker
 * directory and speaker cards use, after validating both inputs so stored
 * data can never shape a path or fragment.
 */
function talkHrefFor(eventSlug: string | null, sessionId: string | null): string | null {
  if (!eventSlug || !sessionId) return null;
  if (!SAFE_EVENT_SLUG.test(eventSlug) || !SAFE_SESSION_ID.test(sessionId)) {
    return null;
  }
  return speakerSessionHref(eventSlug, sessionId);
}
const UNSAFE_VISIBLE_TEXT =
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;

function isArray(value: unknown): value is unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function isPlainRecord(value: unknown): value is Record<PropertyKey, unknown> {
  try {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === null || prototype === Object.prototype;
  } catch {
    return false;
  }
}

/** Read own data properties only; getters and hostile reflection fail closed. */
function ownData(value: unknown, key: PropertyKey): unknown | typeof MISSING {
  if (!isPlainRecord(value) && !isArray(value)) return MISSING;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.hasOwn(descriptor, 'value')
      ? descriptor.value
      : MISSING;
  } catch {
    return MISSING;
  }
}

function visibleStoredText(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  return UNSAFE_VISIBLE_TEXT.test(value) ? null : value;
}

function optionalStoredBlurb(value: unknown): string | null {
  try {
    return normalizeSpeakerBlurb(value === MISSING ? null : value);
  } catch {
    return null;
  }
}

function optionalStoredText(value: unknown): string | null {
  if (value === null || value === MISSING) return null;
  return typeof value === 'string' && !UNSAFE_VISIBLE_TEXT.test(value)
    ? value
    : null;
}

/**
 * Unknown, inherited, accessor, and malformed styles retain the current grid.
 * Only `wall` reads `limit` (integer 1..24, else 24) and `yearFilter` (only an
 * exact `false` turns the chips off); grid and flip stay exactly `{ style }`.
 */
export function parseSpeakersConfig(config: unknown): SpeakersConfig {
  const style = ownData(config, 'style');
  if (style === 'wall') {
    const limit = ownData(config, 'limit');
    return {
      style: 'wall',
      limit:
        typeof limit === 'number' &&
        Number.isSafeInteger(limit) &&
        limit >= 1 &&
        limit <= MAX_SPEAKER_WALL_LIMIT
          ? limit
          : MAX_SPEAKER_WALL_LIMIT,
      yearFilter: ownData(config, 'yearFilter') !== false,
    };
  }
  return { style: style === 'flip' ? 'flip' : 'grid' };
}

/** The largest wall limit among planned SPEAKERS rows; null when none is a wall. */
export function speakerWallLoadLimit(configs: readonly unknown[]): number | null {
  let limit: number | null = null;
  for (const config of configs) {
    const parsed = parseSpeakersConfig(config);
    if (parsed.style === 'wall') limit = Math.max(limit ?? 0, parsed.limit);
  }
  return limit;
}

function firstN<T>(list: readonly T[], count: number): T[] {
  return list.filter((_, index) => index < count);
}

/**
 * Trimmed, whitespace-collapsed, lowercased. The one shared speaker-name key
 * (#2001 round 3): the homepage account-conflict check in
 * public-preview-queries.ts groups with this same function.
 */
const speakerNameKey = strictSpeakerNameKey;

/**
 * Curated names first, in the organizer's order; the rest alphabetically.
 * The collation locale is fixed: the server and the viewer's browser both run
 * this sort, and a locale-dependent order would break hydration.
 */
function byWallOrder(a: HomepageWallSpeaker, b: HomepageWallSpeaker): number {
  if (a.curatedRank === null && b.curatedRank === null) {
    return a.name.localeCompare(b.name, 'en');
  }
  return (a.curatedRank ?? Infinity) - (b.curatedRank ?? Infinity);
}

/**
 * Turn per-year session rows into wall tiles: a visible name and a usable
 * photo are required, one tile per name within a year, curated names first,
 * then the query's alphabetical fill, at most `limit` per year.
 */
export function buildSpeakerWallTiles(
  years: readonly { year: number; rows: readonly SpeakerWallSourceRow[] }[],
  curatedNames: readonly string[],
  limit: number,
  isUsablePhoto: (photo: string) => boolean,
): HomepageWallSpeaker[] {
  const rank = new Map<string, number>();
  curatedNames.forEach((name, index) => {
    const key = speakerNameKey(name);
    if (key && !rank.has(key)) rank.set(key, index);
  });

  return firstN(years, MAX_SPEAKER_WALL_YEARS).flatMap(({ year, rows }) => {
    const seen = new Set<string>();
    const tiles: HomepageWallSpeaker[] = [];
    for (const row of rows) {
      const name = visibleStoredText(row.speakerName);
      const photo = optionalStoredText(row.speakerPhoto);
      if (!name || !photo || !isUsablePhoto(photo)) continue;
      const key = speakerNameKey(name);
      if (seen.has(key)) continue;
      seen.add(key);
      // Same gate as the flip tiles: a draft schedule keeps the talk private.
      const talkTitle = isSchedulePublished(row.event?.scheduleStatus)
        ? visibleStoredText(row.title)
        : null;
      tiles.push({
        name,
        company: visibleStoredText(row.speakerCompany),
        photo,
        talkTitle,
        talkHref: talkTitle ? talkHrefFor(row.event?.slug ?? null, row.id) : null,
        year,
        curatedRank: rank.get(key) ?? null,
      });
    }
    return firstN(tiles.sort(byWallOrder), limit);
  });
}

/** Distinct tile years, newest first. */
export function speakerWallYears(tiles: readonly HomepageWallSpeaker[]): number[] {
  return [...new Set(tiles.map((tile) => tile.year))].sort((a, b) => b - a);
}

/**
 * One year's tiles in wall order, or for "all": one tile per name (the newest
 * year's), curated first, then alphabetical, up to `limit`.
 */
export function speakerWallTilesFor(
  tiles: readonly HomepageWallSpeaker[],
  filter: number | 'all',
  limit: number,
): HomepageWallSpeaker[] {
  if (filter !== 'all') {
    return firstN(tiles.filter((tile) => tile.year === filter), limit);
  }
  const seen = new Set<string>();
  const unique = [...tiles]
    .sort((a, b) => b.year - a.year)
    .filter((tile) => {
      const key = speakerNameKey(tile.name);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(byWallOrder);
  return firstN(unique, limit);
}

const WALL_TALK_HREF =
  /^\/events\/[a-z0-9]+(?:-[a-z0-9]+)*\/schedule#session-[A-Za-z0-9_-]{1,64}$/u;

/** Validate the loader's wall packet at the render boundary, bounded. */
export function normalizeSpeakerWallPacket(packet: unknown): HomepageWallSpeaker[] {
  if (!isArray(packet)) return [];
  const length = ownData(packet, 'length');
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0) {
    return [];
  }
  const tiles: HomepageWallSpeaker[] = [];
  for (let index = 0; index < Math.min(length, MAX_SPEAKER_WALL_TILES); index += 1) {
    const row = ownData(packet, String(index));
    const name = visibleStoredText(ownData(row, 'name'));
    const photo = optionalStoredText(ownData(row, 'photo'));
    const year = ownData(row, 'year');
    const rank = ownData(row, 'curatedRank');
    const href = ownData(row, 'talkHref');
    if (!name || !photo || typeof year !== 'number' || !Number.isSafeInteger(year)) {
      continue;
    }
    const talkTitle = visibleStoredText(ownData(row, 'talkTitle'));
    tiles.push({
      name,
      company: visibleStoredText(ownData(row, 'company')),
      photo,
      talkTitle,
      talkHref:
        talkTitle && typeof href === 'string' && WALL_TALK_HREF.test(href)
          ? href
          : null,
      year,
      curatedRank:
        typeof rank === 'number' && Number.isSafeInteger(rank) && rank >= 0
          ? rank
          : null,
    });
  }
  return tiles;
}

const GRID_STRING_FIELDS = [
  'title',
  'company',
  'blurb',
  'photo',
  'eventSlug',
  'sessionId',
  'talkTitle',
] as const;

function isSafeGridSpeaker(value: unknown): value is PastSpeaker {
  if (!isPlainRecord(value)) return false;

  try {
    // PastSpeakers reads fields directly. Reject accessors anywhere on the row
    // so a hostile extra property cannot become reachable in a future legacy
    // renderer change, but preserve every data value and the row identity.
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !Object.hasOwn(descriptor, 'value')) return false;
    }

    const name = Reflect.getOwnPropertyDescriptor(value, 'name');
    if (!name || !Object.hasOwn(name, 'value') || typeof name.value !== 'string') {
      return false;
    }

    for (const key of GRID_STRING_FIELDS) {
      const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
      if (!descriptor) continue;
      if (!Object.hasOwn(descriptor, 'value')) return false;
      const field = descriptor.value;
      if (field !== null && field !== undefined && typeof field !== 'string') {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function normalizeFlipSpeaker(value: unknown): NormalizedFlipSpeakerSource | null {
  if (!isPlainRecord(value)) return null;
  const name = visibleStoredText(ownData(value, 'name'));
  if (!name) return null;

  return {
    name,
    title: optionalStoredText(ownData(value, 'title')),
    company: optionalStoredText(ownData(value, 'company')),
    blurb: optionalStoredBlurb(ownData(value, 'blurb')),
    photo: optionalStoredText(ownData(value, 'photo')),
    eventSlug: optionalStoredText(ownData(value, 'eventSlug')),
    sessionId: optionalStoredText(ownData(value, 'sessionId')),
    talkTitle: visibleStoredText(ownData(value, 'talkTitle')),
  };
}

function boundedPacketRows(packet: unknown): unknown[] {
  if (!isArray(packet)) return [];
  const length = ownData(packet, 'length');
  if (
    typeof length !== 'number' ||
    !Number.isSafeInteger(length) ||
    length < 0
  ) {
    return [];
  }

  const rows: unknown[] = [];
  const boundedLength = Math.min(length, MAX_HOMEPAGE_FLIP_SPEAKERS);
  for (let index = 0; index < boundedLength; index += 1) {
    rows.push(ownData(packet, String(index)));
  }
  return rows;
}

/**
 * Validate the legacy grid packet without normalizing or bounding it. The
 * default renderer historically handed this exact array to PastSpeakers, so
 * every safe typed value and row beyond the flip-only cap must retain its
 * original identity and byte-level rendering semantics.
 */
export function normalizeHomepageGridSpeakers(
  packet: unknown,
): HomepageGridSpeaker[] {
  if (!isArray(packet)) return [];
  try {
    const length = Reflect.getOwnPropertyDescriptor(packet, 'length')?.value;
    if (
      typeof length !== 'number' ||
      !Number.isSafeInteger(length) ||
      length < 0
    ) {
      return [];
    }
    for (let index = 0; index < length; index += 1) {
      const descriptor = Reflect.getOwnPropertyDescriptor(packet, String(index));
      if (
        !descriptor ||
        !Object.hasOwn(descriptor, 'value') ||
        !isSafeGridSpeaker(descriptor.value)
      ) {
        return [];
      }
    }
    return packet as HomepageGridSpeaker[];
  } catch {
    return [];
  }
}

/**
 * Normalize only the bounded public PastSpeaker packet. Every returned field is
 * an existing stored/projection value (or a link built from two of them); no
 * long-form biography or substitute card copy is derived here.
 */
export function normalizeHomepageFlipSpeakers(
  packet: unknown,
): HomepageFlipSpeaker[] {
  return boundedPacketRows(packet)
    .map(normalizeFlipSpeaker)
    .filter(
      (speaker): speaker is NormalizedFlipSpeakerSource => speaker !== null,
    )
    .flatMap((speaker) =>
      speaker.title && speaker.title.trim().length > 0
        ? [
            {
              name: speaker.name,
              title: speaker.title,
              company: visibleStoredText(speaker.company),
              blurb: speaker.blurb,
              photo: speaker.photo,
              talkTitle: speaker.talkTitle,
              // No published talk title, no link: the projection withholds the
              // title while the event's schedule is a draft, and that gates both.
              talkHref: speaker.talkTitle
                ? talkHrefFor(speaker.eventSlug, speaker.sessionId)
                : null,
            },
          ]
        : [],
    );
}
