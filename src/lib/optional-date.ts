/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Normalize values that may arrive as `Date` instances (server) or ISO
 * strings (RSC props / JSON). Returns null for empty or invalid input.
 */
export function normalizeOptionalDate(
  value: Date | string | null | undefined
): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (value == null || value === "") {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Format a Date | string | null for an HTML `<input type="date">`
 * (`YYYY-MM-DD`). Safe when RSC serializes Prisma Date fields as strings.
 */
export function toDateInputValue(
  value: Date | string | null | undefined
): string {
  const date = normalizeOptionalDate(value);
  return date ? date.toISOString().split("T")[0]! : "";
}
