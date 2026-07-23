/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Central role → permission spine (#419) and post-sign-in role homes (#420).
 *
 * Authorization is data-driven: {@link PERMISSION_MATRIX} lists every action
 * each {@link UserRole} may perform. {@link authorize} is fail-closed —
 * unknown role, unknown action, or missing matrix entry → denied.
 *
 * Existing requireAdmin / requireRole call sites are not mass-migrated; new
 * code should prefer authorize() (and requireAuthorized when a page/action
 * needs the Clerk gate + redirect). A few read-only pages use this as POC.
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
] as const;

export type AuthzAction = (typeof AUTH_ACTIONS)[number];

const AUTH_ACTION_SET: ReadonlySet<string> = new Set(AUTH_ACTIONS);

/** Optional resource context reserved for future multi-tenant scoping (#4). */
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

export function isUserRole(value: string | null | undefined): value is UserRole {
  return (
    typeof value === "string" &&
    (USER_ROLES as readonly string[]).includes(value)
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

// ─── Post-sign-in role homes (#420) ────────────────────────────────────────

/**
 * Default landing path after sign-in for each role.
 *
 * Attendee home is `/profile` (registrations + onboarding entry points to
 * event-scoped `/events/[slug]/me` from #53). Unrecognized / missing role
 * falls back to the attendee default.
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
