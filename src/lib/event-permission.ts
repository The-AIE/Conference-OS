/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Phase-1 event permission gate (The-AIE/Conference-OS#348).
 *
 * `requireSiteAdmin` and `requireEventPermission` admit exactly the
 * callers `requireAdmin` admits. They return its promise unchanged.
 * They do not read the database and they do not branch on the action
 * or the event reference, so a missing reference is not access and is
 * not a new denial either.
 *
 * Known limit: phase 2 (event OWNER/ADMIN, #59–#63) must resolve a
 * child id itself. This module will not. `UNPARSED_EVENT_REF` means
 * the call site had no id yet; it is not an event id and must not be
 * treated as a wildcard.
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
