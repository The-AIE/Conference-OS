/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { normalizeSpeakerBlurb } from '@/lib/speaker-blurb';
import type { PastSpeaker } from '@/components/past-speakers';

export const MAX_HOMEPAGE_FLIP_SPEAKERS = 13;

export interface SpeakersConfig {
  style: 'grid' | 'flip';
}

export interface HomepageFlipSpeaker {
  name: string;
  title: string;
  blurb: string | null;
  photo: string | null;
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
}

const MISSING = Symbol('missing-speaker-field');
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
 * Normalize only the bounded public PastSpeaker packet. The four returned
 * fields are existing stored/projection values; no long-form biography or substitute
 * card copy is derived here.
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
              blurb: speaker.blurb,
              photo: speaker.photo,
            },
          ]
        : [],
    );
}
