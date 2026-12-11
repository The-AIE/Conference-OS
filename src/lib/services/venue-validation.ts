/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma, RoomType } from '@prisma/client';
import { z } from 'zod';
import { shortText, shortTextTrimmed, mediumText } from '@/lib/schemas';
import { normalizeOptionalRoomCapacity } from '@/lib/room-capacity';
import { normalizeOptionalHttpUrl } from '@/lib/url-validation';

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
export function parseVenueInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) {
    if (parsed.data && typeof parsed.data === 'object') for (const key in parsed.data) if (parsed.data[key] === undefined) delete parsed.data[key];
    return parsed.data;
  }
  const paths = parsed.error.issues.flatMap(issue => issue.code === 'unrecognized_keys' ? issue.keys : [issue.path.join('.') || 'input']);
  // Do not reflect field values or arbitrary supplied property names into errors/logs.
  const safePaths = paths.map(path => /^[a-zA-Z][a-zA-Z0-9.]{0,199}$/.test(path) ? path : 'input');
  const capacityError = paths.some(path => path === 'capacity' || path === 'softCapacity') ? ': Capacity must be a positive whole number when set' : ': Invalid field';
  throw new Error(`VALIDATION: ${[...new Set(safePaths)].join(', ')}${capacityError}`);
}
const nonblank = shortText.pipe(shortTextTrimmed).refine(value => value.replace(/[\s\p{White_Space}]/gu, '').length > 0);
const nullableText = mediumText.unwrap().unwrap().nullable();
const capacity = z.number().max(2_147_483_647).nullable().refine(value => normalizeOptionalRoomCapacity(value).ok);
const equipment = z.custom<Prisma.InputJsonObject | Prisma.InputJsonArray | null>(value =>
  (value === null || typeof value === 'object') && boundedVenueJson(value));
function url(field: string, kind: 'link' | 'image' = 'link') {
  return nullableText.transform(value => {
    try { return normalizeOptionalHttpUrl(value, { kind }); }
    catch { throw new Error(`VALIDATION: ${field}: Invalid URL`); }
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
export function validateMergedRoom(room: { capacity: number | null; softCapacity: number | null }) {
  if (room.capacity != null && room.softCapacity != null && room.softCapacity > room.capacity) throw new Error('VALIDATION: softCapacity: Soft capacity cannot exceed capacity');
}
export function roomData<T extends { avEquipment?: Prisma.InputJsonObject | Prisma.InputJsonArray | null }>(fields: T) {
  const { avEquipment, ...scalars } = fields;
  return { ...scalars, ...(avEquipment !== undefined ? { avEquipment: avEquipment === null ? Prisma.DbNull : avEquipment } : {}) };
}
