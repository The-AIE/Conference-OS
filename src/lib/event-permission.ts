/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Delegate requireSiteAdmin and requireEventPermission directly to requireAdmin without querying
 * the database or branching on actions or event references. This gate does not resolve child ids;
 * UNPARSED_EVENT_REF marks an unavailable reference and must never be treated as an event id or
 * wildcard. Callers needing event-level permission must resolve the event ID from child IDs
 * themselves; this module will not perform that resolution.
 */

import { requireAdmin } from "@/lib/auth";
import type { AuthzAction } from "@/lib/authz";

/** Marker recorded when the call site has no event id, slug, or child id. */
export const UNPARSED_EVENT_REF = "unparsed";

export type EventPermissionRef =
  | { eventId: string }
  | { eventSlug: string }
  | {
      resource:
        | "session"
        | "track"
        | "tier"
        | "benefit"
        | "sponsor"
        | "booth"
        | "offer"
        | "room"
        | string;
      id: string;
    };

/**
 * Site-admin gate. Same promise `requireAdmin` returns.
 */
export function requireSiteAdmin(): ReturnType<typeof requireAdmin> {
  return requireAdmin();
}

/**
 * Event-scoped gate. Phase 1 delegates to `requireAdmin`.
 * `action` and `ref` are part of the call so a later phase can enforce
 * them without moving the call. They do not affect the result today.
 */
export function requireEventPermission(
  action: AuthzAction,
  ref: EventPermissionRef,
): ReturnType<typeof requireAdmin> {
  void action;
  void ref;
  return requireAdmin();
}

/**
 * Read an id off an action argument that has not been parsed yet.
 * Does not throw, query, or validate. Preference follows the order of
 * `keys`: an `eventId` or `eventSlug` hit wins over a later child id.
 * A missing or non-string field is skipped. No hit records
 * {@link UNPARSED_EVENT_REF} on `resource`.
 */
export function eventPermissionRefFromInput(
  input: unknown,
  resource: string,
  keys: readonly string[],
): EventPermissionRef {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { resource, id: UNPARSED_EVENT_REF };
  }
  const record = input as Record<string, unknown>;
  for (const key of keys) {
    const field = record[key];
    if (typeof field !== "string" || field.length === 0) continue;
    if (key === "eventId") return { eventId: field };
    if (key === "eventSlug" || key === "slug") return { eventSlug: field };
    return { resource, id: field };
  }
  return { resource, id: UNPARSED_EVENT_REF };
}
