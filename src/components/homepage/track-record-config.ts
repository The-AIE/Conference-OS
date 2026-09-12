/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * TRACK_RECORD config (#1983): the home page's year-round track record,
 * drawn from the Meetup events All Things AI hosted. Pure parser, shared by
 * the renderer and the config-schema registry. Strings are trimmed, unknown
 * keys dropped, and malformed optional fields ignored.
 */

import {
  DEFAULT_HTTP_URL_MAX_LENGTH,
  normalizeOptionalHttpUrl,
} from '@/lib/url-validation';

export const TRACK_RECORD_ACCEPTED_SHAPE =
  '{ eyebrow?: string; title?: string; summary?: string (tokens {hostedCount}, {since}); formats?: Array<{ title: string; detail: string }> (max 4); membership?: { value: string; label: string; source: string }; cta?: { label: string; href: https URL or site path } }';

export const DEFAULT_TRACK_RECORD_TITLE =
  "We don't just have a conference. We have a track record.";

const MAX_FORMATS = 4;

export interface TrackRecordFormat {
  title: string;
  detail: string;
}

export interface TrackRecordMembership {
  value: string;
  label: string;
  source: string;
}

export interface TrackRecordCta {
  label: string;
  href: string;
}

export interface TrackRecordConfig {
  eyebrow: string | null;
  title: string;
  summary: string | null;
  formats: TrackRecordFormat[];
  membership: TrackRecordMembership | null;
  cta: TrackRecordCta | null;
}

const MISSING = Symbol('missing-track-record-property');

/** Own data properties only, so organizer-supplied accessors never run. */
function ownValue(value: unknown, key: string): unknown {
  try {
    if (value === null || typeof value !== 'object') return MISSING;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : MISSING;
  } catch {
    return MISSING;
  }
}

function isPlainRecord(value: unknown): value is object {
  try {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  } catch {
    return false;
  }
}

function text(value: unknown, key: string): string | null {
  const raw = ownValue(value, key);
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function hasUnsafeCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || character === '\\') return true;
  }
  return /\s/u.test(value);
}

/** A site path (never protocol-relative) or a public https URL. */
function safeHref(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > DEFAULT_HTTP_URL_MAX_LENGTH) return null;
  const href = value.trim();
  if (!href || hasUnsafeCharacter(href)) return null;
  if (href.startsWith('/')) return href.startsWith('//') ? null : href;
  try {
    return normalizeOptionalHttpUrl(href, { kind: 'image' });
  } catch {
    return null;
  }
}

function parseFormats(value: unknown): TrackRecordFormat[] {
  try {
    if (!Array.isArray(value) || value.length > MAX_FORMATS) return [];
    const formats: TrackRecordFormat[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const item = ownValue(value, String(index));
      const title = text(item, 'title');
      const detail = text(item, 'detail');
      if (isPlainRecord(item) && title && detail) formats.push({ title, detail });
    }
    return formats;
  } catch {
    return [];
  }
}

function parseMembership(value: unknown): TrackRecordMembership | null {
  if (!isPlainRecord(value)) return null;
  const stat = text(value, 'value');
  const label = text(value, 'label');
  const source = text(value, 'source');
  return stat && label && source ? { value: stat, label, source } : null;
}

function parseCta(value: unknown): TrackRecordCta | null {
  if (!isPlainRecord(value)) return null;
  const label = text(value, 'label');
  const href = safeHref(ownValue(value, 'href'));
  return label && href ? { label, href } : null;
}

export function parseTrackRecordConfig(config: unknown): TrackRecordConfig {
  const source = isPlainRecord(config) ? config : {};
  return {
    eyebrow: text(source, 'eyebrow'),
    title: text(source, 'title') ?? DEFAULT_TRACK_RECORD_TITLE,
    summary: text(source, 'summary'),
    formats: parseFormats(ownValue(source, 'formats')),
    membership: parseMembership(ownValue(source, 'membership')),
    cta: parseCta(ownValue(source, 'cta')),
  };
}
