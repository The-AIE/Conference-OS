/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Pure check-in authorization for #531.
 *
 * The install-wide Clerk `checkin` role is not permission to open an event.
 * Callers pass the membership row already loaded for the requested event id;
 * a null membership is a cross-event denial even when the account's global
 * role is `checkin`.
 */

import type { IdentityResolution } from "@/lib/identity/types";
import { normalizeEmailAddress } from "@/lib/identity/verified-emails";

export type CheckinAudience = "organizer" | "checkin";

export type CheckinDecision =
  | { ok: true; audience: CheckinAudience; userId: string }
  | {
      ok: false;
      reason: "unconfigured" | "transient" | "unauthenticated" | "forbidden";
    };

export type CheckinMembershipSnapshot = {
  role: string;
  status: string;
};

export type CheckinMemberRow = CheckinMembershipSnapshot & {
  id: string;
  userId: string | null;
  email: string;
};

/**
 * A stored Clerk user id is not enough when the row's email disagrees with
 * the caller's verified address. That link can be left behind by an older
 * pattern match. Literal email equality still matches an unlinked row.
 */
export function membershipRowMatchesCaller(
  row: { userId: string | null; email: string },
  caller: { userId: string; email: string | undefined },
): boolean {
  if (row.userId != null && row.userId !== caller.userId) return false;
  const normalized = normalizeEmailAddress(caller.email);
  const stored = normalizeEmailAddress(row.email);
  if (normalized && stored && stored === normalized) return true;
  return row.userId === caller.userId && (!normalized || !stored || stored === normalized);
}

/**
 * Pick the caller's row with literal normalized email equality.
 * Prisma `equals` + `mode: "insensitive"` compiles to ILIKE, where `_` and
 * `%` in an address are wildcards. A REVIEWER row is never linked: writing
 * the caller's user id onto a role that cannot check in would make a later
 * user-id lookup succeed for the wrong grant. An existing user id is not
 * overwritten.
 */
export function matchCheckinMembership(input: {
  userId: string;
  email: string | undefined;
  rows: readonly CheckinMemberRow[];
}): { membership: CheckinMembershipSnapshot | null; linkMemberId: string | null } {
  const matched = input.rows.filter(
    (row) => row.status === "ACTIVE" && membershipRowMatchesCaller(row, input),
  );
  const chosen =
    matched.find((row) => row.role === "OWNER" || row.role === "ADMIN") ??
    matched.find((row) => row.role === "CHECKIN") ??
    matched[0] ??
    null;
  if (!chosen) return { membership: null, linkMemberId: null };
  const grants =
    chosen.role === "OWNER" || chosen.role === "ADMIN" || chosen.role === "CHECKIN";
  const stored = normalizeEmailAddress(chosen.email);
  const normalized = normalizeEmailAddress(input.email);
  const emailMatches = Boolean(normalized && stored && stored === normalized);
  return {
    membership: { role: chosen.role, status: chosen.status },
    linkMemberId:
      grants && emailMatches && chosen.userId == null ? chosen.id : null,
  };
}

/**
 * Decide whether this identity may check in `eventId`.
 * Site admins may. ACTIVE OWNER and ADMIN may, and see organizer fields.
 * ACTIVE CHECKIN may, and sees the narrower kiosk fields. REVIEWER, a
 * removed row, and a global `checkin` role with no row on this event may not.
 */
export function decideEventCheckinAccess(input: {
  eventId: string;
  identity: IdentityResolution;
  membership: CheckinMembershipSnapshot | null;
}): CheckinDecision {
  if (!input.eventId) {
    return { ok: false, reason: "forbidden" };
  }
  const identity = input.identity;
  if (identity.status === "unconfigured") {
    return { ok: false, reason: "unconfigured" };
  }
  if (identity.status === "transient_error") {
    return { ok: false, reason: "transient" };
  }
  if (identity.status === "unauthenticated") {
    return { ok: false, reason: "unauthenticated" };
  }
  if (
    identity.status !== "ok" ||
    !identity.actor ||
    identity.actor.id !== identity.subject
  ) {
    return { ok: false, reason: "forbidden" };
  }
  if (identity.actor.role === "admin") {
    return { ok: true, audience: "organizer", userId: identity.subject };
  }
  const membership = input.membership;
  if (!membership || membership.status !== "ACTIVE") {
    return { ok: false, reason: "forbidden" };
  }
  if (membership.role === "OWNER" || membership.role === "ADMIN") {
    return { ok: true, audience: "organizer", userId: identity.subject };
  }
  if (membership.role === "CHECKIN") {
    return { ok: true, audience: "checkin", userId: identity.subject };
  }
  return { ok: false, reason: "forbidden" };
}

export type CheckinSearchRow = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  avatarUrl: string | null;
  ticketTypeName: string;
  status: string;
  checkInAt: Date | null;
  qrCode: string;
};

export type CheckinSearchHit = {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  avatarUrl: string | null;
  ticketTypeName: string;
  status: string;
  checkInAt: Date | null;
  qrCode: string | null;
};

function queryIsFullQrCode(query: string, qrCode: string): boolean {
  const needle = query.trim().toLowerCase();
  return needle.length > 0 && needle === qrCode.trim().toLowerCase();
}

/**
 * Name and email searches never return the entry credential. Email is
 * included for organizer audiences (OWNER, ADMIN, site admin) so two people
 * with the same name can be told apart, and for anyone when the query is
 * the attendee's full QR code. CHECKIN staff do not receive email or
 * qrCode from a name or partial-code search.
 */
export function projectCheckinSearchHit(
  audience: CheckinAudience,
  query: string,
  row: CheckinSearchRow,
): CheckinSearchHit {
  const matchedQr = queryIsFullQrCode(query, row.qrCode);
  return {
    id: row.id,
    firstName: row.firstName,
    lastName: row.lastName,
    avatarUrl: row.avatarUrl,
    ticketTypeName: row.ticketTypeName,
    status: row.status,
    checkInAt: row.checkInAt,
    email: audience === "organizer" || matchedQr ? row.email : null,
    qrCode: matchedQr ? row.qrCode : null,
  };
}

/**
 * CHECKIN confirmation cards keep email only when this scan presented a QR
 * code. A name-search check-in uses the registration id and must not put the
 * address back into the response. Organizer audiences keep it.
 */
export function redactCheckinAttendeeEmail<T extends { email: string }>(
  audience: CheckinAudience,
  presentedQrCode: string | null | undefined,
  attendee: T,
): T {
  if (audience === "organizer") return attendee;
  if (typeof presentedQrCode === "string" && presentedQrCode.trim().length > 0) {
    return attendee;
  }
  return { ...attendee, email: "" };
}

export type InstallCheckinAccount = {
  userId: string;
  email: string;
  role: string;
};

export type InstallCheckinMembership = {
  eventId: string;
  email: string;
  status: string;
};

export type PlannedCheckinMembership = {
  eventId: string;
  userId: string;
  email: string;
  role: "CHECKIN";
  status: "ACTIVE";
};

/**
 * Safe default for accounts whose Clerk role is the install-wide `checkin`
 * string (#531).
 *
 * - Exactly one event: plan one ACTIVE CHECKIN row so a single-event
 *   install keeps a door desk. An existing row for that email, including
 *   REMOVED, is left alone (a revoked assignment is not reactivated, and
 *   OWNER/ADMIN is not narrowed).
 * - Zero or multiple events: plan nothing. Copying the role onto every
 *   event would keep the install-wide grant. Organizers assign CHECKIN
 *   per event.
 * - Site admins and any role other than `checkin` are not converted.
 * - Accounts without a usable email are skipped. EventMember.email is required.
 */
export function planInstallCheckinMigration(input: {
  accounts: readonly InstallCheckinAccount[];
  eventIds: readonly string[];
  memberships: readonly InstallCheckinMembership[];
}): PlannedCheckinMembership[] {
  const eventIds = [
    ...new Set(input.eventIds.map((id) => id.trim()).filter((id) => id.length > 0)),
  ];
  if (eventIds.length !== 1) return [];
  const eventId = eventIds[0]!;

  const occupied = new Set(
    input.memberships.flatMap((row) => {
      const email = normalizeEmailAddress(row.email);
      return email && row.eventId === eventId ? [`${eventId}\0${email}`] : [];
    }),
  );

  const planned: PlannedCheckinMembership[] = [];
  const seen = new Set<string>();
  for (const account of input.accounts) {
    if (account.role !== "checkin") continue;
    const email = normalizeEmailAddress(account.email);
    const userId = account.userId.trim();
    if (!email || !userId || seen.has(email)) continue;
    seen.add(email);
    if (occupied.has(`${eventId}\0${email}`)) continue;
    planned.push({
      eventId,
      userId,
      email,
      role: "CHECKIN",
      status: "ACTIVE",
    });
  }
  planned.sort((a, b) => a.email.localeCompare(b.email));
  return planned;
}

/**
 * Staff picker lists only assigned events that are already inside the kiosk
 * window. Admins and demo previews keep the window the query returned.
 */
export function checkinPickerEventIds(input: {
  mode: "admin" | "demo" | "staff";
  assignedEventIds: readonly string[];
  windowEventIds: readonly string[];
}): string[] {
  if (input.mode !== "staff") return [...input.windowEventIds];
  const assigned = new Set(input.assignedEventIds);
  return input.windowEventIds.filter((id) => assigned.has(id));
}
