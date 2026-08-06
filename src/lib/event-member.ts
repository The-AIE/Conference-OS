/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Event-scoped membership helpers (#446).
 *
 * Resolves ACTIVE EventMember rows and applies the event-member permission
 * matrix from {@link authorizeEventMember}. Fail-closed when Clerk is
 * unconfigured or the caller has no matching membership.
 */

import { redirect } from "next/navigation";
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
export function normalizeEventMemberEmail(email: string): string {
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
  eventId: string
): Promise<EventMemberAccess | null> {
  if (!eventId || !isIdentityProviderConfigured()) {
    return null;
  }

  let userId: string | null = null;
  let verifiedEmail: string | undefined;

  try {
    // Dedup-safe (#920): a raw `currentUser()` call here would share Next's
    // per-request fetch memoization with the workspace's earlier admin check.
    // The provider adapter owns the same alternate-endpoint retry, so this
    // second provider-neutral resolution cannot silently deny a legitimate
    // EventMember after a transient first attempt.
    const result = await resolveCurrentIdentity();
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

  const orFilters: Array<
    { userId: string } | { email: { equals: string; mode: "insensitive" } }
  > = [{ userId }];
  if (verifiedEmail) {
    orFilters.push({
      email: { equals: verifiedEmail, mode: "insensitive" },
    });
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
        OR: orFilters,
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
  if (member.userId !== userId) {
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
 */
export async function requireEventMemberAction(
  eventId: string,
  action: AuthzAction
): Promise<EventMemberAccess | null> {
  const access = await getEventMemberAccess(eventId);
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
    // Resolves via a dedup-safe retry on a transient Clerk API failure
    // (#920) inside the configured identity adapter. A transient result is
    // tracked so the fail-closed redirect can show a retry state.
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
  let event: { id: string; demoMode: boolean | null } | null = null;
  try {
    event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, demoMode: true },
    });
  } catch {
    event = null;
  }

  if (event && isIdentityProviderConfigured()) {
    const memberAccess = await getEventMemberAccess(event.id);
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

  // Demo path (same rules as requireAdminOrDemoEvent).
  // Cold visitors without the opt-in cookie go to the interstitial (#1068),
  // never auto-granted on demoMode alone (#387).
  if (event?.demoMode === true) {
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

  // Fall back to existing fail-closed behavior (sign-in / unauthorized /
  // auth-retry). Calls the shared helper directly rather than re-deriving
  // through requireAdminOrDemoEvent(eventSlug) — that would silently redo
  // BOTH the Clerk admin resolution (another 2-attempt round trip) and the
  // event/demo-mode lookup already performed above, which risked pushing a
  // real transient-failure case well past the ~1-2s render budget (#920).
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
 * Page gate for event-scoped surfaces that must admit an ACTIVE EventMember
 * in addition to the site-global admin|demo modes `requireAdminOrDemoEvent`
 * allows (cross-vendor review, #972 round 2: the Production Hub project
 * pages called the admin|demo-only gate even though their own server actions
 * already use event-scoped `tasks:view` / `tasks:manage` — an OWNER/ADMIN
 * EventMember who passes the event-workspace layout could never reach the
 * page itself). Mirrors `requireAdminOrDemoEvent`'s `{mode, readOnly}`
 * contract so existing callers change only the import + action names:
 * - Real site admin → `{mode:"admin", readOnly:false}` (unchanged).
 * - ACTIVE EventMember holding `viewAction` → `{mode:"member", readOnly}`,
 *   where `readOnly` is `true` unless the member also holds `manageAction`
 *   (mutations still enforce `manageAction` themselves server-side — this
 *   only decides whether the page renders at all and what it renders as).
 * - Opted-in demo-preview session on a `demoMode` event → `{mode:"demo",
 *   readOnly:true}` (unchanged).
 * - Otherwise fail-closed to the same targets as `requireAdminOrDemoEvent`
 *   (/setup-required, /auth-retry, or /unauthorized).
 */
export async function requireEventScopedPageAccess(
  eventSlug: string,
  eventId: string,
  viewAction: AuthzAction,
  manageAction: AuthzAction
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
      const access = await getEventMemberAccess(eventId);
      if (eventMemberAllows(access, viewAction)) {
        return {
          mode: "member",
          readOnly: !eventMemberAllows(access, manageAction),
        };
      }
    }
  }

  // Demo path: same rule as requireAdminOrDemoEvent — DB must confirm
  // demoMode AND the visitor must have an explicit demo-preview session
  // cookie opt-in (#387). Never auto-grant on mere presence of demoMode.
  // Cold visitors go to the interstitial (#1068), not Clerk sign-in.
  let demoModeConfirmed = false;
  try {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { demoMode: true },
    });
    if (event?.demoMode === true) {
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
 * Server-Action-safe counterpart to `requireEventScopedPageAccess`'s demo
 * branch, for read-only Server Actions that back a page already gated by
 * that function (#972 round 9/10 review: `task-collab-actions.ts`'s
 * `listTaskCollabAction` unconditionally required a real `tasks:view`
 * EventMember, so a demo-preview visitor whose PAGE rendered fine — because
 * the page's own `requireEventScopedPageAccess` grants `{mode:"demo",
 * readOnly:true}` — hit "Not authorized for this event" the moment the
 * client called this action to load the panel's contents).
 *
 * Same authoritative signal as the page gate: the DB `demoMode` column
 * (never a client-supplied value) AND an explicit demo-preview session
 * cookie opt-in (#387) — never auto-granted on `demoMode` alone. Actions
 * cannot `redirect()`, so this returns a boolean instead of the page gate's
 * redirect-or-object contract; callers that get `true` back must still
 * treat the caller as read-only (no clerkUserId, no mutation authority) —
 * this function grants VIEW access only, never `tasks:manage`.
 */
export async function hasDemoPreviewViewAccess(eventId: string): Promise<boolean> {
  try {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { demoMode: true },
    });
    if (event?.demoMode !== true) return false;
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

// ─── General team management (#970 Production Hub team page) ─────────────
//
// Distinct from the two REVIEWER-only helpers above (which back the CFP
// reviewer-invite flow and deliberately never touch role for OWNER/ADMIN
// rows). These operate on any {@link EventMemberRole} — a team page needs to
// add/remove OWNER and ADMIN rows too, not just reviewers.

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
 * @returns `changed: true` when this call actually created a row,
 * reactivated a removed one, or changed the role — `false` for a genuine
 * no-op (already-ACTIVE row, same role, no new `userId`). Callers use this
 * to avoid logging an "added" activity event for a request that changed
 * nothing (cross-vendor review finding: a duplicate/repeat add otherwise
 * recorded a false activity entry every time).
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
