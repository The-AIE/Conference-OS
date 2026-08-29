/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Venue-level booth layout helpers (#276).
 *
 * Pure planning/validation — no Prisma. Server actions and services call
 * planVenueBoothInstantiation before writing event-scoped BoothSpace rows.
 */

import {
  HttpUrlValidationError,
  normalizeOptionalHttpUrl,
} from '@/lib/url-validation';

/** Percentage coords on a floor-plan image (0–100). */
export type BoothGeometry = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type VenueBoothTemplate = {
  id: string;
  boothNumber: string;
  sizeLabel: string;
  geometry: unknown;
  displayOrder: number;
  /** Venue-template lifecycle (#992). Archived templates never instantiate. */
  archived?: boolean;
};

export type PlannedBoothSpaceCreate = {
  boothNumber: string;
  sizeLabel: string;
  geometry: BoothGeometry | null;
  mapUrl: string | null;
  sourceVenueBoothId: string;
};

export type InstantiationPlan = {
  toCreate: PlannedBoothSpaceCreate[];
  /** Booth numbers already present on the event (@@unique([eventId, boothNumber])). */
  skippedAlreadyInstantiated: string[];
  /** Selected venue booth ids that were not in the layout template set. */
  skippedMissing: string[];
  /** Selected archived templates — hard-excluded, never instantiated (#992). */
  skippedArchived: string[];
};

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Coerce Json / form input into a geometry object, or null when absent/invalid.
 * Values are percentage coords; w/h must be positive.
 */
export function parseBoothGeometry(value: unknown): BoothGeometry | null {
  if (value === null || value === undefined || value === '') return null;

  let raw: unknown = value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      raw = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const x = obj.x;
  const y = obj.y;
  const w = obj.w;
  const h = obj.h;
  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isFiniteNumber(w) ||
    !isFiniteNumber(h)
  ) {
    return null;
  }
  if (w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}

/**
 * Normalize geometry form fields into a storable object, or null when all empty.
 * Throws a user-facing Error when partially filled or out of range.
 */
export function geometryFromFormFields(fields: {
  x?: string | number | null;
  y?: string | number | null;
  w?: string | number | null;
  h?: string | number | null;
}): BoothGeometry | null {
  const toNum = (v: string | number | null | undefined): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : NaN;
  };
  const x = toNum(fields.x);
  const y = toNum(fields.y);
  const w = toNum(fields.w);
  const h = toNum(fields.h);
  const present = [x, y, w, h].filter((n) => n !== null);
  if (present.length === 0) return null;
  if (present.length !== 4 || [x, y, w, h].some((n) => n === null || Number.isNaN(n))) {
    throw new Error('Geometry requires all four values: x, y, w, h (percentages).');
  }
  if (w! <= 0 || h! <= 0) {
    throw new Error('Geometry width and height must be positive.');
  }
  return { x: x!, y: y!, w: w!, h: h! };
}

/**
 * Floor-plan image URL: same-origin public asset paths (/…), or absolute HTTPS.
 */
export function normalizeOptionalFloorPlanUrl(
  value: unknown,
  label = 'Floor plan URL'
): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new HttpUrlValidationError(`${label} must be a web address or site path.`);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;

  // Public asset path (e.g. /venues/raleigh-convention-center/ballroom-level.webp)
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    if (/[\s\u0000-\u001f\u007f-\u009f]/u.test(trimmed)) {
      throw new HttpUrlValidationError(
        `${label} cannot contain whitespace or control characters.`
      );
    }
    if (trimmed.length > 2_048) {
      throw new HttpUrlValidationError(
        `${label} must be 2,048 characters or fewer.`
      );
    }
    return trimmed;
  }

  return normalizeOptionalHttpUrl(trimmed, { label, kind: 'image' });
}

/**
 * Plan which venue template booths should become event BoothSpace rows.
 * Skips booth numbers already on the event (unique constraint safe).
 * Dedupes selected ids while preserving first-seen order.
 * Archived templates are hard-excluded (#992): never instantiated, even if selected.
 */
export function planVenueBoothInstantiation(args: {
  selectedVenueBoothIds: string[];
  venueBooths: VenueBoothTemplate[];
  floorPlanUrl: string | null | undefined;
  existingEventBoothNumbers: Iterable<string>;
}): InstantiationPlan {
  const existing = new Set(
    [...args.existingEventBoothNumbers].map((n) => n.trim()).filter(Boolean)
  );
  const byId = new Map(args.venueBooths.map((b) => [b.id, b]));
  const seenIds = new Set<string>();
  const toCreate: PlannedBoothSpaceCreate[] = [];
  const skippedAlreadyInstantiated: string[] = [];
  const skippedMissing: string[] = [];
  const skippedArchived: string[] = [];
  const mapUrl = args.floorPlanUrl ?? null;

  for (const rawId of args.selectedVenueBoothIds) {
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);

    const booth = byId.get(id);
    if (!booth) {
      skippedMissing.push(id);
      continue;
    }

    const boothNumber = booth.boothNumber.trim();
    if (!boothNumber) {
      skippedMissing.push(id);
      continue;
    }

    if (booth.archived) {
      skippedArchived.push(boothNumber);
      continue;
    }

    if (existing.has(boothNumber)) {
      skippedAlreadyInstantiated.push(boothNumber);
      continue;
    }

    // Reserve so duplicate templates with the same number in one batch skip later.
    existing.add(boothNumber);

    toCreate.push({
      boothNumber,
      sizeLabel: booth.sizeLabel.trim() || '10x10',
      geometry: parseBoothGeometry(booth.geometry),
      mapUrl,
      sourceVenueBoothId: booth.id,
    });
  }

  return { toCreate, skippedAlreadyInstantiated, skippedMissing, skippedArchived };
}

/** Sort key for layout lists (displayOrder, then name). */
export function compareLayoutOrder(
  a: { displayOrder: number; name: string },
  b: { displayOrder: number; name: string }
): number {
  if (a.displayOrder !== b.displayOrder) return a.displayOrder - b.displayOrder;
  return a.name.localeCompare(b.name);
}

/** Sort key for booth lists (displayOrder, then boothNumber). */
export function compareBoothOrder(
  a: { displayOrder: number; boothNumber: string },
  b: { displayOrder: number; boothNumber: string }
): number {
  if (a.displayOrder !== b.displayOrder) return a.displayOrder - b.displayOrder;
  return a.boothNumber.localeCompare(b.boothNumber, undefined, { numeric: true });
}
