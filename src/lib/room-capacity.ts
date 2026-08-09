/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Optional Room.capacity helpers (#1251).
 *
 * Null semantic matches session-signups for Session.capacityOverride:
 * null/undefined = unlimited / unknown (not zero, not a sentinel).
 * When a value is set it must be a positive whole number.
 */

/**
 * Normalize optional room capacity for write.
 * Blank/null/undefined → null (unlimited/unknown). Positive integers pass through.
 * Non-positive numbers are rejected so 0 is not stored as a fake capacity.
 */
export function normalizeOptionalRoomCapacity(
  value: number | null | undefined
): { ok: true; capacity: number | null } | { ok: false; error: string } {
  if (value == null) {
    return { ok: true, capacity: null };
  }
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1) {
    return {
      ok: false,
      error: 'Capacity must be a positive whole number when set',
    };
  }
  return { ok: true, capacity: value };
}

/**
 * Client-side capacity field validation.
 * Empty/blank is valid (null = unlimited/unknown). A filled value must be >= 1.
 * Soft capacity may only exceed hard capacity when hard capacity is set.
 */
export function validateRoomCapacityField(
  capacity: number | null,
  softCapacity: number | undefined
): string | null {
  const capacityResult = normalizeOptionalRoomCapacity(capacity);
  if (!capacityResult.ok) {
    return capacityResult.error;
  }
  if (
    softCapacity != null &&
    capacityResult.capacity != null &&
    softCapacity > capacityResult.capacity
  ) {
    return 'Soft capacity cannot exceed capacity';
  }
  return null;
}
