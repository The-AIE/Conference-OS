/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Parse and sanitize EventPageConfig.travelContent JSON for hotel block rates, booking dates and
 * links, and transit text, reusing Venue.parkingInfo through event-page-config.ts and the travel
 * section instead of duplicating parking. Apply nonthrowing defensive parsing on reads and trim,
 * validate, and cap organizer writes; this content does not manage rooming lists or inventory
 * holds.
 */

import { normalizeSchemelessBareDomain } from './url-field-guard';

export type TravelHotelBlock = {
  /** Stable client-generated id (crypto.randomUUID-ish) for React keys and
   * targeted edits/removal. Not a DB primary key — the array is one JSON blob. */
  id: string;
  name: string;
  /** Free-text rate, e.g. "$189/night + tax" or "$150-200 depending on room". */
  rate: string | null;
  /** ISO calendar date (YYYY-MM-DD), no time component. */
  bookingDeadline: string | null;
  bookingUrl: string | null;
  address: string | null;
  notes: string | null;
};

export type EventTravelContent = {
  hotels: TravelHotelBlock[];
  /** Free-text airport/transit guidance. Plain text (rendered with
   * whitespace-pre-wrap), not markdown/HTML — no injection surface. */
  transitInfo: string | null;
};

export const EMPTY_TRAVEL_CONTENT: EventTravelContent = {
  hotels: [],
  transitInfo: null,
};

/** Hard caps so a hostile/buggy client can't bloat the JSON column or the
 * public page. Generous enough for any real conference room-block list. */
export const MAX_HOTEL_BLOCKS = 20;
const MAX_SHORT_FIELD_LEN = 200;
const MAX_LONG_FIELD_LEN = 4000;

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

function cleanString(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

/** True for a well-formed `YYYY-MM-DD` string representing a real calendar date. */
export function isValidDateOnly(value: string): boolean {
  if (!DATE_ONLY_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

function cleanDateOnly(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return isValidDateOnly(trimmed) ? trimmed : null;
}

function cleanUrl(value: unknown): string | null {
  const trimmed = cleanString(value, 2000);
  if (!trimmed) return null;
  try {
    const normalized = normalizeSchemelessBareDomain(trimmed);
    const parsed = new URL(normalized);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      ? normalized
      : null;
  } catch {
    return null;
  }
}

let idCounter = 0;

/** Client-safe stable id generator (crypto.randomUUID with a fallback for
 * older/non-secure-context runtimes such as some test environments). */
export function generateHotelBlockId(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  idCounter += 1;
  return `hotel-${Date.now()}-${idCounter}`;
}

/**
 * Sanitize one raw hotel block. Returns null when there is no usable name —
 * a nameless "hotel" card would be a placeholder, and this codebase never
 * renders placeholders for empty organizer content.
 */
export function sanitizeHotelBlock(raw: unknown): TravelHotelBlock | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const name = cleanString(obj.name, MAX_SHORT_FIELD_LEN);
  if (!name) return null;

  const id =
    typeof obj.id === 'string' && obj.id.trim().length > 0
      ? obj.id.trim().slice(0, 100)
      : generateHotelBlockId();

  return {
    id,
    name,
    rate: cleanString(obj.rate, MAX_SHORT_FIELD_LEN),
    bookingDeadline: cleanDateOnly(obj.bookingDeadline),
    bookingUrl: cleanUrl(obj.bookingUrl),
    address: cleanString(obj.address, MAX_LONG_FIELD_LEN),
    notes: cleanString(obj.notes, MAX_LONG_FIELD_LEN),
  };
}

/**
 * Defensive parse for both the read path (whatever JSON is in the DB) and
 * the write path (organizer-submitted content before persisting). Never
 * throws — unknown/invalid shapes fall back to an empty travel content so
 * the public page never crashes and the admin form never loses everything
 * it can still salvage.
 */
export function sanitizeTravelContent(raw: unknown): EventTravelContent {
  if (!raw || typeof raw !== 'object') {
    return { ...EMPTY_TRAVEL_CONTENT };
  }
  const obj = raw as Record<string, unknown>;

  const hotelsRaw = Array.isArray(obj.hotels) ? obj.hotels : [];
  const hotels = hotelsRaw
    .map(sanitizeHotelBlock)
    .filter((h): h is TravelHotelBlock => h !== null)
    .slice(0, MAX_HOTEL_BLOCKS);

  const transitInfo = cleanString(obj.transitInfo, MAX_LONG_FIELD_LEN);

  return { hotels, transitInfo };
}

/**
 * Normalize a full-form organizer replacement, or reject it when any hotel row has no usable
 * name. Optional fields retain the sanitizer's field-level contract: valid values normalize and
 * empty/invalid values clear without discarding the rest of the submitted travel content.
 */
export function normalizeTravelContentForSave(
  raw: unknown
): EventTravelContent | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.hotels)) return null;

  const hotels: TravelHotelBlock[] = [];
  for (const rawHotel of obj.hotels) {
    const hotel = sanitizeHotelBlock(rawHotel);
    if (!hotel) return null;
    hotels.push(hotel);
  }

  return {
    hotels: hotels.slice(0, MAX_HOTEL_BLOCKS),
    transitInfo: cleanString(obj.transitInfo, MAX_LONG_FIELD_LEN),
  };
}

/** Alias — read path and write path share one sanitizer by design (both
 * must be equally defensive), but the distinct name documents intent at
 * call sites that only ever read. */
export const parseTravelContent = sanitizeTravelContent;

/**
 * Whether the Travel section has anything worth rendering. Mirrors the
 * "sections without data never show placeholders" rule the other landing
 * sections follow (`buildEventPageDataAvailability` in event-page-config.ts).
 * Parking counts too, via the venue's existing data — that's the whole point
 * of reusing it instead of duplicating a parking field here.
 */
export function hasTravelSectionData(
  content: EventTravelContent,
  hasVenueParkingInfo: boolean
): boolean {
  return (
    content.hotels.length > 0 ||
    Boolean(content.transitInfo) ||
    hasVenueParkingInfo
  );
}
