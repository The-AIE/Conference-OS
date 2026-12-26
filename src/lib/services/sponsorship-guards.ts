/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * A blank event id must not become a where-clause that matches every row.
 * Callers that cannot resolve an event fail closed.
 */
export function requireEventId(eventId: string): void {
  if (typeof eventId !== "string" || eventId.length === 0) {
    throw new Error("Event is required.");
  }
}

/**
 * A non-string id is a Prisma filter (`{ not: "" }` matches every row) and
 * is rejected before any lookup or write. A blank id is not a record id.
 */
export function requireRecordId(id: string, label: string): void {
  if (typeof id !== "string" || id.length === 0) {
    throw new Error(`${label} is required.`);
  }
}
