/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { normalizeSpeakerBlurb } from '@/lib/speaker-blurb';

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

export interface HomepageGridSpeaker {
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

function normalizeGridSpeaker(value: unknown): HomepageGridSpeaker | null {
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

/** A fresh safe packet keeps the existing grid HTML stable for valid rows. */
export function normalizeHomepageGridSpeakers(
  packet: unknown,
): HomepageGridSpeaker[] {
  return boundedPacketRows(packet)
    .map(normalizeGridSpeaker)
    .filter((speaker): speaker is HomepageGridSpeaker => speaker !== null);
}

/**
 * Normalize only the bounded public PastSpeaker packet. The four returned
 * fields are existing stored/projection values; no long-form biography or substitute
 * card copy is derived here.
 */
export function normalizeHomepageFlipSpeakers(
  packet: unknown,
): HomepageFlipSpeaker[] {
  return normalizeHomepageGridSpeakers(packet).flatMap((speaker) =>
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
