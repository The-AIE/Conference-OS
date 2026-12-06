/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Define role permissions and post-sign-in homes centrally, denying unknown roles, actions, or
 * missing matrix entries. Prefer authorize and requireAuthorized for new permission checks while
 * existing guards retain their behavior.
 */

import { redirect } from "next/navigation";
import {
  getCurrentUser,
  isClerkConfigured,
  requireAuth,
  type UserRole,
} from "@/lib/auth";

// ─── Actions ───────────────────────────────────────────────────────────────

/**
 * Stable permission action strings. Add new actions here and to
 * {@link PERMISSION_MATRIX} — never invent free-form strings at call sites
 * without extending AUTH_ACTIONS (TypeScript will not catch bare strings
 * unless callers use AuthzAction).
 */
export const AUTH_ACTIONS = [
  /** View organizer workspace surfaces (event list, event dashboard, etc.). */
  "organizer:view",
  /** Site-wide administration landing and org-level tools. */
  "organizer:admin",
  /** Organizer docs / capability reference (read-only). */
  "organizer:docs",
  /** View event reports library and rendered report pages. */
  "reports:view",
  /** Export/print report CSV/PDF-style outputs. */
  "reports:export",
  /** Manage achievement badge catalog (site admin). */
  "badges:manage",
  /** Speaker portal. */
  "speaker:portal",
  /** Sponsor portal. */
  "sponsor:portal",
  /** CFP reviewer queue. */
  "reviewer:queue",
  /** Promoter dashboard. */
  "promoter:dashboard",
  /** Onsite check-in kiosk (not general organizer access). */
  "checkin:kiosk",
  /** Attendee home / profile hub. */
  "attendee:home",
  /** Allow event-scoped CFP scoring without approval authority. */
  "cfp:review",
  /** Restrict event-scoped CFP acceptance, rejection, and waitlisting to admins or owners. */
  "cfp:approve",
  /** Authorize the full event organizer workspace, excluding review-only members. */
  "event:manage",
  /** Allow viewing the event's production project and task board. */
  "tasks:view",
  /** Restrict task mutations and team management to event OWNER/ADMIN roles, matching event:manage. */
  "tasks:manage",
] as const;

export type AuthzAction = (typeof AUTH_ACTIONS)[number];

const AUTH_ACTION_SET: ReadonlySet<string> = new Set(AUTH_ACTIONS);

/** Reserve optional resource context for future tenant-scoped authorization. */
export type AuthzResource =
  | string
  | { type: string; id?: string; eventId?: string }
  | null
  | undefined;

// ─── Permission matrix (role → allowed actions) ────────────────────────────

const ADMIN_ACTIONS: readonly AuthzAction[] = AUTH_ACTIONS;

/**
 * Explicit allow-lists per role. Admin gets every action. Roles only receive
 * the portals/actions they need; anything omitted is denied by authorize().
 */
export const PERMISSION_MATRIX: Readonly<
  Record<UserRole, readonly AuthzAction[]>
> = {
  admin: ADMIN_ACTIONS,
  speaker: ["speaker:portal", "attendee:home"],
  sponsor: ["sponsor:portal", "attendee:home"],
  reviewer: ["reviewer:queue", "attendee:home"],
  promoter: ["promoter:dashboard", "attendee:home"],
  checkin: ["checkin:kiosk"],
  attendee: ["attendee:home"],
};

const USER_ROLES: readonly UserRole[] = [
  "admin",
  "speaker",
  "sponsor",
  "attendee",
  "reviewer",
  "promoter",
  "checkin",
];

// Define event-membership roles separately from site-wide roles.

/**
 * EventMember.role values. Mirrors Prisma `EventMemberRole` without importing
 * the client (keeps this module free of generate-order coupling for pure
 * matrix unit tests).
 */
export const EVENT_MEMBER_ROLES = ["OWNER", "ADMIN", "REVIEWER", "CHECKIN"] as const;

export type EventMemberRoleName = (typeof EVENT_MEMBER_ROLES)[number];

/**
 * Event-scoped allow-lists. OWNER/ADMIN include full event management + CFP
 * review/approve. Pure REVIEWER is CFP scoring only — never organizer:view or
 * event:manage. Same fail-closed discipline as {@link PERMISSION_MATRIX}.
 */
export const EVENT_MEMBER_PERMISSION_MATRIX: Readonly<
  Record<EventMemberRoleName, readonly AuthzAction[]>
> = {
  OWNER: [
    "organizer:view",
    "organizer:docs",
    "reports:view",
    "reports:export",
    "reviewer:queue",
    "cfp:review",
    "cfp:approve",
    "event:manage",
    "tasks:view",
    "tasks:manage",
    "checkin:kiosk",
    "attendee:home",
  ],
  ADMIN: [
    "organizer:view",
    "organizer:docs",
    "reports:view",
    "reports:export",
    "reviewer:queue",
    "cfp:review",
    "cfp:approve",
    "event:manage",
    "tasks:view",
    "tasks:manage",
    "checkin:kiosk",
    "attendee:home",
  ],
  REVIEWER: ["reviewer:queue", "cfp:review", "attendee:home"],
  /** Onsite desk for this event only. No organizer workspace or CFP scoring. */
  CHECKIN: ["checkin:kiosk"],
};

export function isUserRole(value: string | null | undefined): value is UserRole {
  return (
    typeof value === "string" &&
    (USER_ROLES as readonly string[]).includes(value)
  );
}

export function isEventMemberRole(
  value: string | null | undefined
): value is EventMemberRoleName {
  return (
    typeof value === "string" &&
    (EVENT_MEMBER_ROLES as readonly string[]).includes(value)
  );
}

export function isAuthzAction(
  value: string | null | undefined
): value is AuthzAction {
  return typeof value === "string" && AUTH_ACTION_SET.has(value);
}

/**
 * Fail-closed authorization check.
 *
 * @param role - Clerk publicMetadata.role (or null/undefined)
 * @param action - Permission action string (prefer {@link AuthzAction})
 * @param resource - Optional resource context (reserved; not yet enforced)
 * @returns true only when the role is known and the matrix allows the action
 */
export function authorize(
  role: string | null | undefined,
  action: string,
  resource?: AuthzResource
): boolean {
  // Reserved for future event/org scoping — currently unused so that the
  // signature is stable for call sites. Touching resource must not widen access.
  void resource;

  if (!isAuthzAction(action)) {
    return false;
  }
  if (!isUserRole(role)) {
    return false;
  }
  const allowed = PERMISSION_MATRIX[role];
  return allowed.includes(action);
}

/**
 * Reuse the central action catalog for event-membership authorization. Deny unknown membership
 * roles or actions.
 */
export function authorizeEventMember(
  role: string | null | undefined,
  action: string,
  resource?: AuthzResource
): boolean {
  void resource;

  if (!isAuthzAction(action)) {
    return false;
  }
  if (!isEventMemberRole(role)) {
    return false;
  }
  const allowed = EVENT_MEMBER_PERMISSION_MATRIX[role];
  return allowed.includes(action);
}

/**
 * Page / Server Action gate: require auth, then authorize(action).
 * Redirects to sign-in or /unauthorized on failure (fail-closed).
 * Returns the Clerk userId when allowed.
 */
export async function requireAuthorized(
  action: AuthzAction,
  returnPath?: string
): Promise<string> {
  const userId = await requireAuth(returnPath);
  const user = await getCurrentUser();
  const role = user?.role;
  if (!authorize(role, action)) {
    if (!isClerkConfigured) {
      redirect("/setup-required");
    }
    redirect("/unauthorized");
  }
  return userId;
}

// Map signed-in roles to their default landing pages.

/**
 * Send attendees to /profile for registrations and event onboarding, with event-scoped homes under
 * /events/[slug]/me. Unknown or missing roles use the attendee default.
 */
export const ROLE_HOME_PATHS: Readonly<Record<UserRole, string>> = {
  admin: "/organizer",
  speaker: "/speaker",
  sponsor: "/sponsor",
  reviewer: "/reviewer",
  promoter: "/promoter",
  checkin: "/checkin",
  attendee: "/profile",
};

/** Attendee / unknown-role fallback used by post-sign-in routing. */
export const DEFAULT_ROLE_HOME_PATH = ROLE_HOME_PATHS.attendee;

/**
 * Resolve where a signed-in user should land after auth.
 * Unknown or missing role → attendee default.
 */
export function resolvePostSignInPath(
  role: string | null | undefined
): string {
  if (isUserRole(role)) {
    return ROLE_HOME_PATHS[role];
  }
  return DEFAULT_ROLE_HOME_PATH;
}
