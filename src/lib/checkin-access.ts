/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Load the EventMember row for one event and apply decideEventCheckinAccess.
 * A global Clerk `checkin` role does not skip the membership lookup.
 */

import { redirect } from "next/navigation";
import type { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import {
  isIdentityProviderConfigured,
  redirectFailClosed,
  requireCheckinAdminOrDemoSession,
  resolveCurrentIdentity,
} from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import type { IdentityResolution } from "@/lib/identity/types";
import { normalizeEmailAddress } from "@/lib/identity/verified-emails";
import {
  decideEventCheckinAccess,
  matchCheckinMembership,
  membershipRowMatchesCaller,
  type CheckinAudience,
  type CheckinDecision,
  type CheckinMemberRow,
  type CheckinMembershipSnapshot,
} from "@/lib/checkin-event-role";

export type CheckinGrant = {
  audience: CheckinAudience;
  userId: string;
};

async function loadEventMembership(
  eventId: string,
  userId: string,
  email: string | undefined,
): Promise<CheckinMembershipSnapshot | null> {
  const rows = await prisma.eventMember.findMany({
    where: { eventId, status: "ACTIVE" },
    select: { id: true, role: true, status: true, userId: true, email: true },
  });
  const selected = matchCheckinMembership({
    userId,
    email,
    rows: rows as CheckinMemberRow[],
  });
  if (!selected.membership) return null;
  const chosen = rows.find((row) => row.id === selected.linkMemberId) ??
    rows.find(
      (row) =>
        row.role === selected.membership?.role &&
        row.status === "ACTIVE" &&
        membershipRowMatchesCaller(row, { userId, email }),
    );
  if (!chosen) return null;
  try {
    // Confirm the row is still the active grant we read. A removed row, a
    // role change, or a user id already claimed by someone else does not
    // match, so this request does not keep the stale role. Only an empty
    // user id is filled in.
    const confirmed = await prisma.eventMember.updateMany({
      where: {
        id: chosen.id,
        eventId,
        status: "ACTIVE",
        role: chosen.role,
        email: chosen.email,
        OR: [{ userId }, { userId: null }],
      },
      data: { userId },
    });
    if (confirmed.count !== 1) return null;
  } catch {
    return null;
  }
  return selected.membership;
}

export async function listAssignedCheckinEventIds(
  userId: string,
  email: string | undefined,
): Promise<string[]> {
  const normalized = normalizeEmailAddress(email);
  const rows = await prisma.eventMember.findMany({
    where: {
      status: "ACTIVE",
      role: { in: ["OWNER", "ADMIN", "CHECKIN"] },
    },
    select: { eventId: true, userId: true, email: true },
  });
  const ids = rows.flatMap((row) =>
    membershipRowMatchesCaller(row, { userId, email: normalized ?? undefined })
      ? [row.eventId]
      : [],
  );
  return [...new Set(ids)];
}

export async function resolveEventCheckinAccess(
  eventId: string,
  identity?: IdentityResolution,
): Promise<CheckinDecision> {
  const resolved = identity ?? (await resolveCurrentIdentity());
  if (
    !eventId ||
    resolved.status !== "ok" ||
    !resolved.actor ||
    resolved.actor.id !== resolved.subject ||
    resolved.actor.role === "admin"
  ) {
    return decideEventCheckinAccess({
      eventId,
      identity: resolved,
      membership: null,
    });
  }
  const membership = await loadEventMembership(
    eventId,
    resolved.subject,
    resolved.actor.email,
  );
  return decideEventCheckinAccess({
    eventId,
    identity: resolved,
    membership,
  });
}

export async function requireEventCheckinAccess(
  eventId: string,
  returnPath = "/checkin",
): Promise<CheckinGrant> {
  const decision = await resolveEventCheckinAccess(eventId);
  if (decision.ok) {
    return { audience: decision.audience, userId: decision.userId };
  }
  if (decision.reason === "unconfigured") {
    redirect("/setup-required");
  }
  if (decision.reason === "transient" || decision.reason === "unauthenticated") {
    return redirectFailClosed(returnPath, decision.reason === "transient");
  }
  redirect("/unauthorized");
}

/**
 * API twin of requireEventCheckinAccess. A grant means the caller may
 * proceed. A NextResponse is the denial.
 */
export async function requireEventCheckinAccessApi(
  eventId: string,
  identity?: IdentityResolution,
): Promise<NextResponse | CheckinGrant> {
  const decision = await resolveEventCheckinAccess(eventId, identity);
  if (decision.ok) {
    return { audience: decision.audience, userId: decision.userId };
  }
  if (decision.reason === "unconfigured" || decision.reason === "transient") {
    return errorResponse("ERR_AUTH_003");
  }
  if (decision.reason === "unauthenticated") {
    return errorResponse("ERR_AUTH_001");
  }
  return errorResponse("ERR_AUTH_002");
}

export type CheckinIndexAccess =
  | { mode: "admin"; readOnly: false }
  | { mode: "demo"; readOnly: true }
  | { mode: "staff"; readOnly: false; eventIds: string[] };

/**
 * Event picker gate. Site admins see the kiosk window. Check-in staff and
 * event OWNER/ADMIN/CHECKIN members see only their assigned events. Demo
 * preview stays on the existing read-only path.
 */
export async function resolveCheckinIndexAccess(
  returnPath = "/checkin",
): Promise<CheckinIndexAccess> {
  if (isIdentityProviderConfigured()) {
    const identity = await resolveCurrentIdentity();
    if (identity.status === "transient_error") {
      return redirectFailClosed(returnPath, true);
    }
    if (
      identity.status === "ok" &&
      identity.actor &&
      identity.actor.id === identity.subject
    ) {
      if (identity.actor.role === "admin") {
        return { mode: "admin", readOnly: false };
      }
      const eventIds = await listAssignedCheckinEventIds(
        identity.subject,
        identity.actor.email,
      );
      if (identity.actor.role === "checkin" || eventIds.length > 0) {
        return { mode: "staff", readOnly: false, eventIds };
      }
    }
  }

  const legacy = await requireCheckinAdminOrDemoSession(returnPath);
  if (legacy.mode === "demo") {
    return { mode: "demo", readOnly: true };
  }
  // Identity was not available to scope a staff session. Show no events
  // rather than the full catalog.
  return { mode: "staff", readOnly: false, eventIds: [] };
}
