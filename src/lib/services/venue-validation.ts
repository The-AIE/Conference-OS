/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { appError } from '@/lib/errors';
import { Prisma, RoomType } from '@prisma/client';
import { z } from 'zod';
import { shortText, shortTextTrimmed, mediumText } from '@/lib/schemas';
import { normalizeOptionalRoomCapacity } from '@/lib/room-capacity';
import { HttpUrlValidationError, normalizeOptionalHttpUrl } from '@/lib/url-validation';

// Bound work before serialization, including for direct callers outside JSON-RPC.
export function boundedVenueJson(value: unknown): boolean {
  const stack = [{ value, depth: 0 }];
  let nodes = 0;
  try {
    while (stack.length) {
      const { value: item, depth } = stack.pop()!;
      if (++nodes > 512) return false;
      if (item === null || typeof item === 'boolean') continue;
      if (typeof item === 'number') { if (!Number.isFinite(item)) return false; continue; }
      if (typeof item === 'string') { if (item.length > 2000) return false; continue; }
      if (typeof item !== 'object' || depth >= 8) return false;
      const array = Array.isArray(item);
      if (!array && ![Object.prototype, null].includes(Object.getPrototypeOf(item))) return false;
      const keys = Reflect.ownKeys(item).filter(key => !(array && key === 'length'));
      if (keys.length > 128 || (array && keys.length !== item.length)) return false;
      for (const key of keys) {
        const field = Object.getOwnPropertyDescriptor(item, key)!;
        if (typeof key !== 'string' || key.length > 200 || (array && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= item.length)) || !field.enumerable || !('value' in field)) return false;
        stack.push({ value: field.value, depth: depth + 1 });
      }
    }
    return Buffer.byteLength(JSON.stringify(value), 'utf8') <= 16384;
  } catch { return false; /* Reject hostile direct-call objects without leaking runtime errors. */ }
}
export class VenueValidationError extends Error {
  constructor(readonly fields: string[], readonly reason: 'required' | 'invalid' | 'capacity' | 'softCapacity' | 'url', message: string) { super(message); }
  toPublicError() {
    const reasons = { required: 'Invalid field', invalid: 'Invalid field', capacity: 'Capacity must be a positive whole number when set', softCapacity: 'Soft capacity cannot exceed capacity', url: 'Invalid URL' };
    const safe = this.fields.length > 0 && this.fields.every(field => field === "eventId" || Object.hasOwn(organizerFieldLabels, field));
    return appError('ERR_API_001', { message: safe ? `VALIDATION: ${this.fields.join(', ')}: ${reasons[this.reason]}` : 'VALIDATION: Invalid field' });
  }
  machineMessage() { return `VALIDATION: ${this.fields.join(', ')}: ${this.reason === 'url' ? 'Invalid URL' : this.reason === 'required' ? 'Invalid field' : this.message}`; }
}
const organizerFieldLabels: Record<string, string> = {
  name: 'Name', address: 'Address', city: 'City', state: 'State', zip: 'Zip', country: 'Country',
  website: 'Website', mapUrl: 'Map URL', parkingInfo: 'Parking information', accessibilityInfo: 'Accessibility information',
  emergencyContact: 'Emergency contact', floorPlanUrl: 'Floor plan URL', wifiNetwork: 'Wi-Fi network', wifiPassword: 'Wi-Fi password',
  id: 'Identifier', venueId: 'Venue', capacity: 'Capacity', softCapacity: 'Soft capacity', roomType: 'Room type',
  floor: 'Floor', building: 'Building', avEquipment: 'AV equipment', accessibleEntrance: 'Accessible entrance', notes: 'Notes', isActive: 'Active status',
};
export function organizerVenueError(error: unknown, fallback: string): string {
  if (error instanceof VenueValidationError) {
    if (error.reason === 'required' && fallback.endsWith('room')) return 'Room name is required';
    if (error.reason !== 'invalid') return error.message;
    const labels = [...new Set(error.fields.map(field => organizerFieldLabels[field.split('.')[0]]).filter((label): label is string => Boolean(label)))];
    if (!labels.length) return 'A submitted field is invalid.';
    return labels.length === 1 ? `${labels[0]} is invalid.` : `${labels.join(', ')} are invalid.`;
  }
  if (error instanceof Error && ['Unauthorized', 'Forbidden', 'Venue not found.', 'Room not found.'].includes(error.message)) return error.message;
  return fallback;
}
export function parseVenueInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) {
    if (parsed.data && typeof parsed.data === 'object') for (const key in parsed.data) if (parsed.data[key] === undefined) delete parsed.data[key];
    return parsed.data;
  }
  const paths = parsed.error.issues.flatMap(issue => issue.code === 'unrecognized_keys' ? issue.keys : [issue.path.join('.') || 'input']);
  // Do not reflect field values or arbitrary supplied property names into errors/logs.
  const fields = [...new Set(paths.map(path => /^[a-zA-Z][a-zA-Z0-9.]{0,199}$/.test(path) ? path : 'input'))];
  if (paths.every(path => path === 'capacity' || path === 'softCapacity')) throw new VenueValidationError(fields, 'capacity', 'Capacity must be a positive whole number when set');
  const requiredFields = new Set(['name', 'address', 'city', 'state', 'zip']);
  const onlyRequiredFailures = parsed.error.issues.every(issue => {
    const path = issue.path.join('.');
    if (!requiredFields.has(path)) return false;
    if (issue.code === 'too_small' || issue.code === 'custom') return true;
    if (issue.code !== 'invalid_type' || input === null || typeof input !== 'object') return false;
    const field = Object.getOwnPropertyDescriptor(input, path);
    return !field || ('value' in field && field.value == null);
  });
  if (onlyRequiredFailures) throw new VenueValidationError(fields, 'required', 'Name, address, city, state, and zip are required');
  throw new VenueValidationError(fields, 'invalid', 'Invalid field');
}
const nonblank = shortText.pipe(shortTextTrimmed).refine(value => value.replace(/[\s\p{White_Space}]/gu, '').length > 0);
const nullableText = mediumText.unwrap().unwrap().nullable();
const capacity = z.number().max(2_147_483_647).nullable().refine(value => normalizeOptionalRoomCapacity(value).ok);
const equipment = z.custom<Prisma.InputJsonObject | Prisma.InputJsonArray | null>(value =>
  (value === null || typeof value === 'object') && boundedVenueJson(value));
function url(field: string, kind: 'link' | 'image' = 'link') {
  return nullableText.transform(value => {
    try { return normalizeOptionalHttpUrl(value, { kind, label: { website: 'Venue website', mapUrl: 'Venue map URL', floorPlanUrl: 'Venue floor plan URL' }[field] }); }
    catch (error) { if (error instanceof HttpUrlValidationError) throw new VenueValidationError([field], 'url', error.message); throw error; }
  });
}
const venueFields = z.object({
  name: nonblank, address: nonblank, city: nonblank, state: nonblank, zip: nonblank,
  country: nonblank, website: url('website'), mapUrl: url('mapUrl'), parkingInfo: nullableText,
  accessibilityInfo: nullableText, emergencyContact: nullableText, floorPlanUrl: url('floorPlanUrl', 'image'),
}).strict();
const organizerVenueFields = venueFields.extend({ wifiNetwork: nullableText, wifiPassword: nullableText });
export const venueCreate = venueFields.partial().extend({ name: nonblank, address: nonblank, city: nonblank, state: nonblank, zip: nonblank, country: nonblank.default('USA') });
export const organizerVenueCreate = organizerVenueFields.partial().extend(venueCreate.shape);
export const venueUpdate = venueFields.partial().extend({ id: nonblank });
export const organizerVenueUpdate = organizerVenueFields.partial().extend({ id: nonblank });
const roomFields = z.object({
  name: nonblank, capacity, softCapacity: capacity, roomType: z.enum(RoomType),
  floor: nullableText, building: nullableText, avEquipment: equipment,
  accessibleEntrance: z.boolean(), notes: nullableText, isActive: z.boolean(),
}).strict();
export const roomCreate = roomFields.partial().extend({ name: nonblank, roomType: z.enum(RoomType), venueId: nonblank, capacity: capacity.default(null), softCapacity: capacity.default(null), accessibleEntrance: z.boolean().default(true), isActive: z.boolean().default(true) });
export const roomUpdate = roomFields.partial().extend({ id: nonblank, venueId: nonblank.optional() });
export function normalizeOrganizerVenue<T extends Record<string, unknown>>(input: T) {
  const normalized: Record<string, unknown> = { ...input };
  for (const field of ['parkingInfo', 'accessibilityInfo', 'emergencyContact', 'wifiNetwork', 'wifiPassword']) {
    if (typeof normalized[field] === 'string' && !normalized[field].trim()) normalized[field] = null;
  }
  if (normalized.country === undefined || (typeof normalized.country === 'string' && !normalized.country.trim())) normalized.country = 'USA';
  return normalized;
}
export function validateMergedRoom(room: { capacity: number | null; softCapacity: number | null }) {
  if (room.capacity != null && room.softCapacity != null && room.softCapacity > room.capacity) throw new VenueValidationError(['softCapacity'], 'softCapacity', 'Soft capacity cannot exceed capacity');
}
export function roomData<T extends { avEquipment?: Prisma.InputJsonObject | Prisma.InputJsonArray | null }>(fields: T) {
  const { avEquipment, ...scalars } = fields;
  return { ...scalars, ...(avEquipment !== undefined ? { avEquipment: avEquipment === null ? Prisma.DbNull : avEquipment } : {}) };
}
