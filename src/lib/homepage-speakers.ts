/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { normalizeSpeakerBlurb } from '@/lib/speaker-blurb';
import { speakerSessionHref } from '@/lib/speaker-session-href';
import type { PastSpeaker } from '@/components/past-speakers';

export const MAX_HOMEPAGE_FLIP_SPEAKERS = 13;

export interface SpeakersConfig {
  style: 'grid' | 'flip';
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

/** Unknown, inherited, accessor, and malformed styles retain the current grid. */
export function parseSpeakersConfig(config: unknown): SpeakersConfig {
  const style = ownData(config, 'style');
  return { style: style === 'flip' ? 'flip' : 'grid' };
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
