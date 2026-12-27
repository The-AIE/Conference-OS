/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Resolve active event memberships and apply authorizeEventMember permissions. Fail closed when the
 * identity provider is unconfigured or no matching membership exists.
 */

import { reviewerMembershipFilter } from '@/lib/reviewer-membership';
import { redirect } from "next/navigation";
import { isPubliclyListedVisibility, type EventVisibilityValue } from "@/lib/event-access";
import type { EventMemberRole } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  getCurrentUser,
  isIdentityProviderConfigured,
  redirectFailClosed,
  redirectToDemoPreviewInterstitial,
  resolveCurrentIdentity,
} from "@/lib/auth";
import {
  authorizeEventMember,
  isEventMemberRole,
  type AuthzAction,
} from "@/lib/authz";
import {
  filterOrganizerNavForWorkspaceAccess,
  isOrganizerNavReachableForEventMember,
} from "@/lib/event-member-nav";

export type { EventMemberRole };
export {
  filterOrganizerNavForWorkspaceAccess,
  isOrganizerNavReachableForEventMember,
};

export type EventMemberRecord = {
  id: string;
  eventId: string;
  role: EventMemberRole;
  email: string;
  userId: string | null;
  status: string;
};

export type EventMemberAccess =
  | {
      kind: "global_admin";
      clerkUserId: string;
      eventMemberRole: null;
    }
  | {
      kind: "member";
      clerkUserId: string;
      eventMemberRole: EventMemberRole;
      memberId: string;
    };

/**
 * Normalize email for EventMember unique-key matching (same rule as CFP).
 */
function normalizeEventMemberEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Rank for "highest role wins" when multiple rows could match (should not
 * happen under @@unique([eventId, email]), but keep fail-safe).
 */
const ROLE_RANK: Record<EventMemberRole, number> = {
  OWNER: 3,
  ADMIN: 2,
  REVIEWER: 1,
};

export function pickHighestEventMemberRole(
  roles: readonly EventMemberRole[]
): EventMemberRole | null {
  if (roles.length === 0) return null;
  let best: EventMemberRole | null = null;
  let bestRank = 0;
  for (const role of roles) {
    if (!isEventMemberRole(role)) continue;
    const rank = ROLE_RANK[role];
    if (rank > bestRank) {
      best = role;
      bestRank = rank;
    }
  }
  return best;
}

/**
 * Load ACTIVE membership for the current user on an event. Auto-links userId
 * when matched by verified email. Returns null when none / fail-closed.
 */
export async function getEventMemberAccess(
  eventId: string,
  resolveIdentity = resolveCurrentIdentity,
  options: { linkIdentity?: boolean } = {},
): Promise<EventMemberAccess | null> {
  if (!eventId || !isIdentityProviderConfigured()) {
    return null;
  }

  let userId: string | null = null;
  let verifiedEmail: string | undefined;

  try {
    // Use the identity adapter's retry strategy instead of sharing a memoized currentUser() failure
    // with the earlier workspace check. A transient first request must not become a cached denial for a
    // valid event member.
    const result = await resolveIdentity();
    if (result.status !== "ok") {
      return null;
    }
    userId = result.subject;
    const user = result.actor;
    if (!user || user.id !== result.subject) {
      return null;
    }

    if (user.role === "admin") {
      return {
        kind: "global_admin",
        clerkUserId: userId,
        eventMemberRole: null,
      };
    }

    if (user.email) {
      verifiedEmail = normalizeEventMemberEmail(user.email);
    }
  } catch {
    return null;
  }

  if (!userId) {
    return null;
  }

  let member: {
    id: string;
    role: EventMemberRole;
    userId: string | null;
    status: string;
  } | null = null;

  try {
    member = await prisma.eventMember.findFirst({
      where: {
        eventId,
        status: "ACTIVE",
        OR: reviewerMembershipFilter({ userId }, verifiedEmail),
      },
      select: {
        id: true,
        role: true,
        userId: true,
        status: true,
      },
    });
  } catch {
    return null;
  }

  if (!member) {
    return null;
  }

  // Auto-link clerk userId on first authenticated match.
  if (options.linkIdentity !== false && member.userId !== userId) {
    try {
      await prisma.eventMember.update({
        where: { id: member.id },
        data: { userId },
      });
    } catch {
      // Non-fatal; grant this request.
    }
  }

  return {
    kind: "member",
    clerkUserId: userId,
    eventMemberRole: member.role,
    memberId: member.id,
  };
}

/**
 * Pure check: does this event-member access allow the action?
 * Global admin is treated as full allow for known actions.
 */
export function eventMemberAllows(
  access: EventMemberAccess | null,
  action: string
): boolean {
  if (!access) return false;
  if (access.kind === "global_admin") {
    // Site-wide admin is not an EventMemberRole; they pass every known action
    // at the event layer (mirrors requireAdmin behavior).
    return authorizeEventMember("OWNER", action);
  }
  return authorizeEventMember(access.eventMemberRole, action);
}

/**
 * Server Action / page helper: require EventMember (or global admin) for action.
 * Returns access or null (caller maps to error). Fail-closed.
 * Set linkIdentity=false when denied attempts must perform no incidental writes.
 */
export async function requireEventMemberAction(
  eventId: string,
  action: AuthzAction,
  options: { linkIdentity?: boolean } = {},
): Promise<EventMemberAccess | null> {
  const access = await getEventMemberAccess(
    eventId, resolveCurrentIdentity, options,
  );
  if (!eventMemberAllows(access, action)) {
    return null;
  }
  return access;
}

/**
 * Paths a pure REVIEWER may open under `/organizer/events/[slug]/…`.
 * Everything else redirects to the public reviewer portal.
 */
export function isReviewerAllowedOrganizerPath(pathname: string): boolean {
  // Match .../cfp and .../cfp/... (review queue, management is admin-only
  // via server actions; page shell may still render CFP nav).
  return /\/organizer\/events\/[^/]+\/cfp(?:\/|$)/.test(pathname);
}

/** The partner-application queue, whose open must not link an address-matched grant. */
export function isCommunityApplicationsPath(pathname: string, eventSlug: string): boolean {
  const base = `/organizer/events/${eventSlug}/community-applications`;
  return pathname === base || pathname.startsWith(`${base}/`) || pathname.startsWith(`${base}?`);
}

/**
 * Event workspace gate for layout: admin/demo (existing) OR EventMember.
 * Pure REVIEWER is only allowed on CFP paths; otherwise redirect /reviewer.
 */
export async function requireEventWorkspaceAccess(
  eventSlug: string,
  pathname?: string
): Promise<{
  mode: "admin" | "demo" | "member";
  readOnly: boolean;
  eventMemberRole: EventMemberRole | null;
  reviewerOnly: boolean;
}> {
  // Prefer existing admin/demo gate when it succeeds.
  // We cannot "try" requireAdminOrDemoEvent without catching redirects, so
  // reimplement the decision tree with EventMember as an additional path.

  let transientError = false;

  if (isIdentityProviderConfigured()) {
    // Use the configured adapter's retry-safe identity resolution and retain transient failure status
    // so the fail-closed redirect can offer a retry state.
    const result = await resolveCurrentIdentity();
    if (
      result.status === "ok" &&
      result.actor?.id === result.subject &&
      result.actor.role === "admin"
    ) {
      return {
        mode: "admin",
        readOnly: false,
        eventMemberRole: null,
        reviewerOnly: false,
      };
    }
    transientError = result.status === "transient_error";
  }

  // Resolve event for membership + demo.
  let event: { id: string; demoMode: boolean | null; visibility: EventVisibilityValue } | null = null;
  try {
    event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, demoMode: true, visibility: true },
    });
  } catch {
    event = null;
  }

  if (event && isIdentityProviderConfigured()) {
    // The partner-application queue promises that opening it writes nothing, including
    // through this enclosing workspace gate.
    const linkIdentity = !isCommunityApplicationsPath(pathname ?? "", eventSlug);
    const memberAccess = await getEventMemberAccess(event.id, resolveCurrentIdentity, { linkIdentity });
    if (memberAccess?.kind === "member") {
      const role = memberAccess.eventMemberRole;
      const reviewerOnly = role === "REVIEWER";

      if (reviewerOnly) {
        const path = pathname ?? "";
        // When pathname is unknown (layout without headers path), allow shell
        // only if the request is for a CFP path — pages under non-CFP still
        // re-check. Prefer redirect when we know the path is disallowed.
        if (path && !isReviewerAllowedOrganizerPath(path)) {
          redirect("/reviewer");
        }
        // Reviewers need cfp:review; without it, fail closed.
        if (!authorizeEventMember(role, "cfp:review")) {
          redirect("/unauthorized");
        }
        return {
          mode: "member",
          readOnly: false,
          eventMemberRole: role,
          reviewerOnly: true,
        };
      }

      // OWNER / ADMIN event members get full event workspace (event-scoped).
      if (!authorizeEventMember(role, "event:manage")) {
        redirect("/unauthorized");
      }
      return {
        mode: "member",
        readOnly: false,
        eventMemberRole: role,
        reviewerOnly: false,
      };
    }
  }

  // Require explicit demo cookie opt-in as well as database demoMode. Send cold visitors to the
  // interstitial rather than granting access from the event flag alone.
  if (event?.demoMode === true && isPubliclyListedVisibility(event.visibility)) {
    let sessionActive = false;
    try {
      const { readDemoSessionCookies } = await import(
        "@/lib/demo-mode-session-server"
      );
      const session = await readDemoSessionCookies();
      sessionActive = session.active;
    } catch {
      sessionActive = false;
    }
    if (sessionActive) {
      return {
        mode: "demo",
        readOnly: true,
        eventMemberRole: null,
        reviewerOnly: false,
      };
    }
    return redirectToDemoPreviewInterstitial(eventSlug, pathname);
  }

  // Use the shared fail-closed redirect to avoid repeating the event lookup and full admin gate.
  // Known transient failures redirect immediately; otherwise it re-resolves the actor to distinguish
  // an unauthenticated visitor from an identity-provider failure.
  if (!isIdentityProviderConfigured()) {
    redirect("/setup-required");
  }
  await redirectFailClosed(`/organizer/events/${eventSlug}`, transientError);
  // Unreachable: redirectFailClosed always redirects (throws NEXT_REDIRECT).
  return {
    mode: "admin",
    readOnly: false,
    eventMemberRole: null,
    reviewerOnly: false,
  };
}

/**
 * Admit site administrators, active event members holding viewAction, or explicitly opted-in demo
 * visitors, otherwise use the standard fail-closed destinations. Members are read-only unless they
 * hold manageAction and demo visitors are always read-only; mutations must independently enforce
 * their own permissions.
 */
export async function requireEventScopedPageAccess(
  eventSlug: string,
  eventId: string,
  viewAction: AuthzAction,
  manageAction: AuthzAction,
  /** Pass linkIdentity=false when opening the page must write nothing. Default is unchanged. */
  options: { linkIdentity?: boolean } = {}
): Promise<{ mode: "admin" | "demo" | "member"; readOnly: boolean }> {
  let transientError = false;

  if (isIdentityProviderConfigured()) {
    const result = await resolveCurrentIdentity();
    if (
      result.status === "ok" &&
      result.actor?.id === result.subject &&
      result.actor.role === "admin"
    ) {
      return { mode: "admin", readOnly: false };
    }
    transientError = result.status === "transient_error";

    if (result.status === "ok") {
      const access = await getEventMemberAccess(eventId, resolveCurrentIdentity, options);
      if (eventMemberAllows(access, viewAction)) {
        return {
          mode: "member",
          readOnly: !eventMemberAllows(access, manageAction),
        };
      }
    }
  }

  // Require both the database demoMode flag and explicit demo-session opt-in. Send cold visitors to
  // the preview interstitial rather than granting access or sending them to Clerk sign-in.
  let demoModeConfirmed = false;
  try {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { demoMode: true, visibility: true },
    });
    if (event?.demoMode === true && isPubliclyListedVisibility(event.visibility)) {
      demoModeConfirmed = true;
      const { readDemoSessionCookies } = await import(
        "@/lib/demo-mode-session-server"
      );
      const session = await readDemoSessionCookies();
      if (session.active) {
        return { mode: "demo", readOnly: true };
      }
    }
  } catch {
    // DB / cookie error: fail closed below.
  }
  if (demoModeConfirmed) {
    return redirectToDemoPreviewInterstitial(eventSlug);
  }

  if (!isIdentityProviderConfigured()) {
    redirect("/setup-required");
  }
  return redirectFailClosed(`/organizer/events/${eventSlug}`, transientError);
}

/**
 * Provide a boolean demo-view check for read-only Server Actions using the same database flag and
 * explicit cookie opt-in as the page gate. True grants view access only, with no clerkUserId or
 * mutation authority; callers must preserve that read-only boundary.
 */
export async function hasDemoPreviewViewAccess(eventId: string): Promise<boolean> {
  try {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { demoMode: true, visibility: true },
    });
    if (event?.demoMode !== true || !isPubliclyListedVisibility(event.visibility)) return false;
    const { readDemoSessionCookies } = await import(
      "@/lib/demo-mode-session-server"
    );
    const session = await readDemoSessionCookies();
    return session.active;
  } catch {
    // DB / cookie error: fail closed, same posture as the page gate.
    return false;
  }
}

/**
 * Upsert an ACTIVE EventMember row (used when inviting CFP reviewers).
 * Does not demote an existing OWNER/ADMIN to REVIEWER.
 */
export async function upsertEventMemberReviewer(params: {
  eventId: string;
  email: string;
  userId?: string | null;
}): Promise<{ id: string }> {
  const email = normalizeEventMemberEmail(params.email);
  const existing = await prisma.eventMember.findUnique({
    where: {
      eventId_email: { eventId: params.eventId, email },
    },
    select: { id: true, role: true },
  });

  if (existing) {
    // Never demote OWNER/ADMIN. Reactivate REVIEWER (or leave elevated roles).
    const data: {
      status: string;
      userId?: string | null;
      role?: EventMemberRole;
    } = {
      status: "ACTIVE",
    };
    if (params.userId) {
      data.userId = params.userId;
    }
    if (existing.role === "REVIEWER") {
      data.role = "REVIEWER";
    }
    await prisma.eventMember.update({
      where: { id: existing.id },
      data,
    });
    return { id: existing.id };
  }

  const created = await prisma.eventMember.create({
    data: {
      eventId: params.eventId,
      email,
      role: "REVIEWER",
      status: "ACTIVE",
      userId: params.userId ?? null,
    },
    select: { id: true },
  });
  return created;
}

/**
 * Soft-remove REVIEWER membership only (OWNER/ADMIN untouched).
 */
export async function softRemoveEventMemberReviewer(params: {
  eventId: string;
  email: string;
}): Promise<void> {
  const email = normalizeEventMemberEmail(params.email);
  await prisma.eventMember.updateMany({
    where: {
      eventId: params.eventId,
      email,
      role: "REVIEWER",
      status: "ACTIVE",
    },
    data: { status: "REMOVED" },
  });
}

/** For tests / call sites that already have a user context. */
export async function getCurrentUserForEventMember(): Promise<{
  id: string;
  email?: string;
  role: string;
} | null> {
  return getCurrentUser();
}

// Manage all event-member roles for the team page, including owners and administrators. The
// reviewer-invite helpers above deliberately affect only reviewer memberships.

/** List ACTIVE members of an event, most-recently-added first. */
export async function listEventMembers(
  eventId: string
): Promise<EventMemberRecord[]> {
  const rows = await prisma.eventMember.findMany({
    where: { eventId, status: "ACTIVE" },
    orderBy: { createdAt: "desc" },
    select: { id: true, eventId: true, role: true, email: true, userId: true, status: true },
  });
  return rows;
}

/**
 * Add a team member, or reactivate + set the role on a previously-removed
 * row for the same (eventId, email). Unlike {@link upsertEventMemberReviewer},
 * this DOES set the requested role on an existing ACTIVE row too — a team
 * page is explicitly a role-management surface, not just a reviewer-invite
 * shortcut.
 */
/**
 * Return changed only when membership creation, reactivation, identity linkage, or role update
 * actually occurs. Callers use it to avoid false activity entries on duplicate adds.
 */
export async function upsertEventMember(params: {
  eventId: string;
  email: string;
  role: EventMemberRole;
  userId?: string | null;
}): Promise<{ id: string; changed: boolean }> {
  const email = normalizeEventMemberEmail(params.email);
  const existing = await prisma.eventMember.findUnique({
    where: { eventId_email: { eventId: params.eventId, email } },
    select: { id: true, status: true, role: true, userId: true },
  });

  if (existing) {
    const changed =
      existing.status !== "ACTIVE" ||
      existing.role !== params.role ||
      (Boolean(params.userId) && existing.userId !== params.userId);
    await prisma.eventMember.update({
      where: { id: existing.id },
      data: {
        status: "ACTIVE",
        role: params.role,
        ...(params.userId ? { userId: params.userId } : {}),
      },
    });
    return { id: existing.id, changed };
  }

  const created = await prisma.eventMember.create({
    data: {
      eventId: params.eventId,
      email,
      role: params.role,
      status: "ACTIVE",
      userId: params.userId ?? null,
    },
    select: { id: true },
  });
  return { id: created.id, changed: true };
}

/** Soft-remove any ACTIVE member (any role) by (eventId, email). */
/**
 * @returns `removed: true` only if a row was actually ACTIVE and got
 * flipped to REMOVED — `false` for a no-op (unknown email, or already
 * REMOVED). Callers use this to avoid logging a "removed" activity event
 * for a request that changed nothing.
 */
export async function softRemoveEventMember(params: {
  eventId: string;
  email: string;
}): Promise<{ removed: boolean }> {
  const email = normalizeEventMemberEmail(params.email);
  const result = await prisma.eventMember.updateMany({
    where: { eventId: params.eventId, email, status: "ACTIVE" },
    data: { status: "REMOVED" },
  });
  return { removed: result.count > 0 };
}
