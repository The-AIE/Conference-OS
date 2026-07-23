/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Offsite / side events (#72 / B31) — pure helpers.
 *
 * Keyless "Open in Maps" is the required default (no API key). Optional
 * Google Maps Embed is gated behind GOOGLE_MAPS_API_KEY on the server.
 */

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export interface OffsiteEventFormInput {
  title: string;
  description?: string | null;
  startTime?: string | Date | null;
  endTime?: string | Date | null;
  locationName?: string | null;
  address?: string | null;
  /** Optional override; when empty we build a keyless maps URL from address. */
  mapsUrl?: string | null;
  sponsorId?: string | null;
  capacity?: number | null;
  isPublished?: boolean;
}

export interface ParsedOffsiteEvent {
  title: string;
  description: string | null;
  startTime: Date | null;
  endTime: Date | null;
  locationName: string | null;
  address: string | null;
  mapsUrl: string | null;
  sponsorId: string | null;
  capacity: number | null;
  isPublished: boolean;
}

function emptyToNull(value: string | null | undefined): string | null {
  if (value == null) return null;
  const t = value.trim();
  return t === '' ? null : t;
}

function parseOptionalDate(
  value: string | Date | null | undefined
): ParseResult<Date | null> {
  if (value == null || value === '') return { ok: true, value: null };
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      return { ok: false, error: 'Invalid date' };
    }
    return { ok: true, value: value };
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return { ok: false, error: 'Invalid date' };
  }
  return { ok: true, value: date };
}

/** Build a maps query string from address and/or location name. */
export function mapsQueryFromLocation(input: {
  address?: string | null;
  locationName?: string | null;
}): string | null {
  const address = emptyToNull(input.address ?? null);
  const locationName = emptyToNull(input.locationName ?? null);
  if (address && locationName) return `${locationName}, ${address}`;
  return address ?? locationName;
}

/**
 * Keyless Google Maps search URL — works with zero env config.
 * https://www.google.com/maps/search/?api=1&query=...
 */
export function buildGoogleMapsSearchUrl(query: string): string {
  const q = query.trim();
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}

/** Apple Maps deep link (opens native app on iOS/macOS when available). */
export function buildAppleMapsUrl(query: string): string {
  const q = query.trim();
  return `https://maps.apple.com/?q=${encodeURIComponent(q)}`;
}

/** geo: URI for mobile native maps handoff. */
export function buildGeoUri(query: string): string {
  return `geo:0,0?q=${encodeURIComponent(query.trim())}`;
}

/**
 * Resolve the primary "Open in Maps" href for an offsite event.
 * Prefer an explicit mapsUrl; otherwise build a keyless Google Maps link
 * from address / location name.
 */
export function resolveOpenInMapsUrl(input: {
  mapsUrl?: string | null;
  address?: string | null;
  locationName?: string | null;
}): string | null {
  const explicit = emptyToNull(input.mapsUrl ?? null);
  if (explicit) return explicit;
  const query = mapsQueryFromLocation(input);
  if (!query) return null;
  return buildGoogleMapsSearchUrl(query);
}

/**
 * Optional Google Maps Embed iframe src. Returns null when the key is
 * missing or there is nothing to geocode — callers must still show the
 * keyless open-in-maps link.
 */
export function buildGoogleMapsEmbedUrl(
  query: string,
  apiKey: string | null | undefined
): string | null {
  const key = apiKey?.trim();
  if (!key) return null;
  const q = query.trim();
  if (!q) return null;
  return `https://www.google.com/maps/embed/v1/place?key=${encodeURIComponent(key)}&q=${encodeURIComponent(q)}`;
}

/** Server-side: read optional Maps key (never required for open-in-maps). */
export function getGoogleMapsApiKey(): string | null {
  const key = process.env.GOOGLE_MAPS_API_KEY?.trim();
  return key ? key : null;
}

/** Format a Date for datetime-local inputs (local wall clock). */
export function toDateTimeLocalValue(
  value: Date | string | null | undefined
): string {
  if (value == null || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/** Validate and normalize organizer offsite create/update input. */
export function parseOffsiteEventInput(
  input: OffsiteEventFormInput
): ParseResult<ParsedOffsiteEvent> {
  const title = (input.title ?? '').trim();
  if (!title) return { ok: false, error: 'Title is required' };
  if (title.length > 200) {
    return { ok: false, error: 'Title must be 200 characters or fewer' };
  }

  const description = emptyToNull(input.description ?? null);
  if (description && description.length > 10_000) {
    return { ok: false, error: 'Description must be 10,000 characters or fewer' };
  }

  const locationName = emptyToNull(input.locationName ?? null);
  if (locationName && locationName.length > 300) {
    return { ok: false, error: 'Location name must be 300 characters or fewer' };
  }

  const address = emptyToNull(input.address ?? null);
  if (address && address.length > 500) {
    return { ok: false, error: 'Address must be 500 characters or fewer' };
  }

  let mapsUrl = emptyToNull(input.mapsUrl ?? null);
  if (mapsUrl) {
    if (mapsUrl.length > 2_048) {
      return { ok: false, error: 'Maps URL is too long' };
    }
    // Allow http(s) maps deep links only when overridden.
    try {
      const u = new URL(mapsUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        return { ok: false, error: 'Maps URL must be http(s)' };
      }
    } catch {
      return { ok: false, error: 'Maps URL is not a valid URL' };
    }
  } else {
    // Auto-fill keyless Google Maps from address/location when not overridden.
    const query = mapsQueryFromLocation({ address, locationName });
    mapsUrl = query ? buildGoogleMapsSearchUrl(query) : null;
  }

  const start = parseOptionalDate(input.startTime ?? null);
  if (!start.ok) return { ok: false, error: 'Start time is invalid' };
  const end = parseOptionalDate(input.endTime ?? null);
  if (!end.ok) return { ok: false, error: 'End time is invalid' };

  if (start.value && end.value && end.value.getTime() < start.value.getTime()) {
    return { ok: false, error: 'End time must be on or after start time' };
  }

  let capacity: number | null = null;
  if (input.capacity != null) {
    const n = Number(input.capacity);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) {
      return { ok: false, error: 'Capacity must be a positive whole number' };
    }
    if (n > 100_000) {
      return { ok: false, error: 'Capacity is too large' };
    }
    capacity = n;
  }

  const sponsorId = emptyToNull(input.sponsorId ?? null);

  return {
    ok: true,
    value: {
      title,
      description,
      startTime: start.value,
      endTime: end.value,
      locationName,
      address,
      mapsUrl,
      sponsorId,
      capacity,
      isPublished: input.isPublished === true,
    },
  };
}
