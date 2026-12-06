/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { redirect } from "next/navigation";
import { isPubliclyListedVisibility } from "@/lib/event-access";
import { headers } from "next/headers";
import type { NextResponse } from "next/server";
import { buildSignInUrl, normalizeReturnPath } from "@/lib/auth-redirect";
import {
  buildDemoPreviewInterstitialPath,
  isSafeDemoPreviewNextPath,
} from "@/lib/demo-mode";
import { errorResponse } from "@/lib/errors";
import { clerkIdentityProvider } from "@/lib/identity/clerk";
import {
  getIdentityProvider,
  isIdentityProviderConfigured,
} from "@/lib/identity/provider";
import type { IdentityActor, IdentityResolution } from "@/lib/identity/types";

export type UserRole =
  | "admin"
  | "speaker"
  | "sponsor"
  | "attendee"
  | "reviewer"
  | "promoter"
  | "checkin";

/**
 * Fail-closed gate (BACKLOG B-1 / S-1). If Clerk isn't configured with real
 * keys, every gated call below redirects to the static /setup-required page
 * instead of granting a synthetic admin session. Never widen this to "allow
 * through" on misconfiguration.
 */
export const isClerkConfigured = clerkIdentityProvider.isConfigured();

/** Provider-neutral configuration check for new server-side code. */
export { isIdentityProviderConfigured };

/**
 * Best-effort return path for post-sign-in redirect. Prefers an explicit
 * path; falls back to Next.js request URL headers when present.
 */
async function resolveReturnPath(returnPath?: string): Promise<string> {
  if (returnPath && returnPath.startsWith("/")) return returnPath;
  try {
    const h = await headers();
    const full =
      h.get("x-url") ||
      h.get("x-invoke-path") ||
      h.get("next-url") ||
      "";
    if (full.startsWith("/")) return full;
    if (full.startsWith("http")) {
      const u = new URL(full);
      return `${u.pathname}${u.search}`;
    }
    const path = h.get("x-pathname") || h.get("x-matched-path");
    if (path?.startsWith("/")) {
      const search = h.get("x-search") || "";
      return `${path}${search}`;
    }
  } catch {
    // headers() unavailable outside a request — bare sign-in is fine.
  }
  return "";
}

async function redirectToSignIn(returnPath?: string): Promise<never> {
  const path = await resolveReturnPath(returnPath);
  redirect(buildSignInUrl(path));
}

function actorFromResolution(
  resolution: IdentityResolution
): IdentityActor | null {
  return resolution.status === "ok" &&
    resolution.actor?.id === resolution.subject
    ? resolution.actor
    : null;
}

/** Identity-unknown page target — never /sign-in, which loops on a live session. */
function redirectToAuthRetry(returnPath: string): never {
  const safeReturnPath = normalizeReturnPath(returnPath);
  redirect(
    safeReturnPath
      ? `/auth-retry?returnPath=${encodeURIComponent(safeReturnPath)}`
      : "/auth-retry"
  );
}

/**
 * Shared fail-closed page branch for IdentityResolution. Confirmed
 * anonymous visitors still go to sign-in; identity-unknown goes to
 * /auth-retry. Returns the confirmed `ok` resolution.
 */
async function requireOkIdentity(
  returnPath?: string
): Promise<Extract<IdentityResolution, { status: "ok" }>> {
  const result = await resolveCurrentIdentity();
  switch (result.status) {
    case "ok":
      return result;
    case "unconfigured":
      redirect("/setup-required");
      break;
    case "transient_error":
      redirectToAuthRetry(
        (await resolveReturnPath(returnPath)) || returnPath || ""
      );
      break;
    case "unauthenticated":
      await redirectToSignIn(returnPath);
      break;
  }
  // redirect() / redirectToSignIn() throw; keep the return type honest.
  throw new Error("identity fail-closed redirect did not throw");
}

/**
 * Use the configured provider's subject lookup for pages that need no profile: return a live
 * subject, send confirmed anonymous users to sign-in, and preserve lookup failures as unknown
 * identity. Role and profile requirements belong in requireOkIdentity.
 */
async function requireResolvedSubject(returnPath?: string): Promise<string> {
  if (!isIdentityProviderConfigured()) {
    redirect("/setup-required");
  }
  let subject: string | null;
  try {
    subject = await getIdentityProvider().getSubject();
  } catch {
    redirectToAuthRetry(
      (await resolveReturnPath(returnPath)) || returnPath || ""
    );
  }
  if (subject) return subject;
  return redirectToSignIn(returnPath);
}

/** Atomic provider-neutral resolution used by guards that distinguish outages. */
export async function resolveCurrentIdentity(): Promise<IdentityResolution> {
  const identity = getIdentityProvider();
  if (!identity.isConfigured()) return { status: "unconfigured" };
  return identity.resolveActor();
}

export async function requireAuth(returnPath?: string) {
  return requireResolvedSubject(returnPath);
}

/**
 * Resolve the page actor once, distinguishing anonymous, unconfigured, transient failure, and
 * mismatched actor/subject outcomes with their respective redirects. Do not follow this with
 * getCurrentUser because a second lookup can misclassify an outage as unauthorized access.
 */
export async function requirePageActor(
  returnPath?: string
): Promise<IdentityActor> {
  const result = await requireOkIdentity(returnPath);
  const actor = actorFromResolution(result);
  if (!actor) {
    redirect("/unauthorized");
  }
  return actor;
}

export async function requireRole(role: UserRole, returnPath?: string) {
  const result = await requireOkIdentity(returnPath);

  // Read the role straight off the user object rather than
  // sessionClaims.metadata — the latter only exists if the Clerk
  // instance's session token has been manually customized (Dashboard →
  // Sessions → Customize session token → add {"metadata":
  // "{{user.public_metadata}}"}). Reading via currentUser() works
  // out of the box with zero dashboard configuration required.
  const userRole = actorFromResolution(result)?.role;
  if (userRole !== role && userRole !== "admin") {
    redirect("/unauthorized");
  }
  return result.subject;
}

/**
 * @deprecated Use requireSiteAdmin for site-wide gates or requireEventPermission for event-scoped
 * access. Keep this underlying requireRole implementation so existing auth mocks control the
 * helpers without creating a recursive alias.
 */
export async function requireAdmin() {
  return requireRole("admin");
}

/**
 * Allow check-in staff and admins only for check-in pages and mutations. This gate does not confer
 * general organizer access.
 */
export async function requireCheckinOrAdmin(returnPath?: string, eventId?: string) {
  const result = await requireOkIdentity(returnPath);
  const userRole = actorFromResolution(result)?.role;
  if (userRole !== "checkin" && userRole !== "admin") {
    redirect("/unauthorized");
  }
  if (eventId !== undefined && !(await hasCheckinAssignment(result, eventId))) {
    redirect("/checkin?notAssigned=1");
  }
  return result.subject;
}

async function hasCheckinAssignment(result: IdentityResolution, eventId: string) {
  const actor = actorFromResolution(result);
  if (actor?.role === "admin") return true;
  if (!actor || actor.role !== "checkin" || !eventId) return false;
  try {
    const { prisma } = await import("@/lib/db");
    const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true } });
    if (!event) return false;
    const assignment = await prisma.eventCheckinAssignment.findUnique({
      where: { eventId_userId: { eventId: event.id, userId: actor.id } },
      select: { active: true },
    });
    return assignment?.active === true;
  } catch {
    // Database errors can contain identity parameters; never propagate those details.
    throw new Error("Unable to verify check-in assignment");
  }
}

/**
 * Give real check-in staff and admins full home access, with read-only demo-event listings for
 * verified demo visitors. This gate never authorizes check-in mutations.
 */
export async function requireCheckinAdminOrDemoSession(
  returnPath = "/checkin"
): Promise<{ mode: "staff" | "demo"; readOnly: boolean }> {
  let identityResult: Awaited<ReturnType<typeof resolveCurrentIdentity>> | null =
    null;
  if (isIdentityProviderConfigured()) {
    identityResult = await resolveCurrentIdentity();
    if (
      identityResult.status === "ok" &&
      identityResult.actor?.id === identityResult.subject &&
      (identityResult.actor.role === "admin" ||
        identityResult.actor.role === "checkin")
    ) {
      return { mode: "staff", readOnly: false };
    }
  }

  try {
    const { readDemoSessionCookies } = await import(
      "@/lib/demo-mode-session-server"
    );
    const session = await readDemoSessionCookies();
    if (session.active) {
      const { prisma } = await import("@/lib/db");
      const demoEventCount = await prisma.event.count({
        where: { demoMode: true },
      });
      if (demoEventCount > 0) {
        return { mode: "demo", readOnly: true };
      }
    }
  } catch {
    // fail closed below
  }

  if (!isIdentityProviderConfigured()) {
    redirect("/setup-required");
  }
  // Send unknown identity to /auth-retry because redirecting a live but unresolved session to sign-in
  // can loop. Confirmed signed-in users without staff access go to /unauthorized.
  if (identityResult?.status === "transient_error") {
    redirectToAuthRetry(returnPath);
  }
  if (identityResult?.status === "ok" && identityResult.subject) {
    redirect("/unauthorized");
  }
  await redirectToSignIn(returnPath);
  // Unreachable — redirect throws
  return { mode: "staff", readOnly: false };
}

/**
 * Give admins the full organizer event catalog and verified demo visitors only the read-only
 * demo-event listing.
 */
export async function requireAdminOrDemoSessionForOrganizerHome(): Promise<{
  mode: "admin" | "demo";
  readOnly: boolean;
}> {
  let identityResult: Awaited<ReturnType<typeof resolveCurrentIdentity>> | null =
    null;
  if (isIdentityProviderConfigured()) {
    identityResult = await resolveCurrentIdentity();
    if (
      identityResult.status === "ok" &&
      identityResult.actor?.id === identityResult.subject &&
      identityResult.actor.role === "admin"
    ) {
      return { mode: "admin", readOnly: false };
    }
  }

  try {
    const { readDemoSessionCookies } = await import(
      "@/lib/demo-mode-session-server"
    );
    const session = await readDemoSessionCookies();
    if (session.active) {
      const { prisma } = await import("@/lib/db");
      const demoEventCount = await prisma.event.count({
        where: { demoMode: true },
      });
      if (demoEventCount > 0) {
        return { mode: "demo", readOnly: true };
      }
    }
  } catch {
    // fail closed
  }

  if (!isIdentityProviderConfigured()) {
    redirect("/setup-required");
  }
  // Send unknown identity to /auth-retry rather than risking a sign-in loop for a live session.
  // Confirmed signed-in non-admins go to /unauthorized.
  if (identityResult?.status === "transient_error") {
    redirectToAuthRetry("/organizer/events");
  }
  if (identityResult?.status === "ok" && identityResult.subject) {
    redirect("/unauthorized");
  }
  await redirectToSignIn("/organizer/events");
  return { mode: "admin", readOnly: false };
}

/**
 * Authenticate signed-in portal users, with read-only preview for verified demo sessions only when
 * the sponsor's event enables demoMode. Any resolved subject returns writable user mode; callers
 * remain responsible for checking sponsor linkage or admin authorization.
 */
export async function requireAuthOrDemoEventSponsor(
  eventSponsorId: string,
  returnPath: string
): Promise<{ mode: "user" | "demo"; readOnly: boolean; userId: string | null }> {
  let identityResult: IdentityResolution | null = null;
  if (isIdentityProviderConfigured()) {
    identityResult = await resolveCurrentIdentity();
    if (identityResult.status === "ok" && identityResult.subject) {
      return {
        mode: "user",
        readOnly: false,
        userId: identityResult.subject,
      };
    }
  }

  try {
    const { readDemoSessionCookies } = await import(
      "@/lib/demo-mode-session-server"
    );
    const session = await readDemoSessionCookies();
    if (session.active) {
      const { isDemoModeEventSponsor } = await import("@/lib/demo-mode-server");
      if (await isDemoModeEventSponsor(eventSponsorId)) {
        return { mode: "demo", readOnly: true, userId: null };
      }
    }
  } catch {
    // fail closed
  }

  if (!isIdentityProviderConfigured()) {
    redirect("/setup-required");
  }
  if (identityResult?.status === "transient_error") {
    redirectToAuthRetry(returnPath);
  }
  await redirectToSignIn(returnPath);
  return { mode: "user", readOnly: false, userId: null };
}

/**
 * Shared fail-closed API branch. Identity-unknown uses the existing 503
 * auth-infrastructure code (`ERR_AUTH_003`), never an unauthenticated 401.
 */
async function requireOkIdentityApi(): Promise<
  | { error: NextResponse; result?: undefined }
  | { error: null; result: Extract<IdentityResolution, { status: "ok" }> }
> {
  const result = await resolveCurrentIdentity();
  if (result.status === "unconfigured" || result.status === "transient_error") {
    return { error: errorResponse("ERR_AUTH_003") };
  }
  if (result.status === "unauthenticated") {
    return { error: errorResponse("ERR_AUTH_001") };
  }
  return { error: null, result };
}

export async function requireCheckinOrAdminApi(eventId?: string): Promise<NextResponse | null> {
  const gate = await requireOkIdentityApi();
  if (gate.error) return gate.error;
  const userRole = actorFromResolution(gate.result)?.role;
  if (userRole !== "checkin" && userRole !== "admin") {
    return errorResponse("ERR_AUTH_002");
  }
  if (eventId !== undefined && !(await hasCheckinAssignment(gate.result, eventId))) {
    return errorResponse("ERR_AUTH_002", {
      message: "Not assigned to this event",
      extra: { success: false, message: "Not assigned to this event" },
    });
  }
  return null;
}

/**
 * Discriminated result of resolving the current user's admin role via
 * Clerk. `"ok"` is a real, trustworthy authorization answer (including a
 * null/non-admin role — that is NOT an error, it's "definitely not an
 * admin"). `"unauthenticated"` means `auth()` (local JWT verification, no
 * network call) found no session at all. `"transient_error"` means we could
 * not get a real answer from Clerk's backend API after retrying via a
 * genuinely different endpoint (see below) — callers must still fail
 * closed, but should show a distinguishable "temporary hiccup, try again"
 * state rather than treating this identically to a confirmed non-admin.
 */
export type ClerkAdminRoleResult =
  | { status: "ok"; userId: string; role: string | undefined }
  | { status: "unconfigured" }
  | { status: "unauthenticated" }
  | { status: "transient_error" };

/**
 * Result of {@link resolveClerkCurrentUser}. `user` is the full Clerk
 * backend `User` object (not just role) so callers that need more than
 * `publicMetadata.role` — e.g. {@link getEventMemberAccess}'s email lookup —
 * get the same dedup-safe retry instead of duplicating it with their own
 * unprotected `currentUser()` call.
 */
export type ClerkCurrentUserResult = IdentityResolution;

/**
 * Resolve identity through the shared provider so transient profile failures remain distinct from
 * anonymous sessions. The Clerk provider retries through a filtered user-list endpoint to avoid
 * replaying Next's memoized get-user rejection; bounded waits do not cancel SDK requests that lack
 * AbortSignal support.
 */
export async function resolveClerkCurrentUser(): Promise<ClerkCurrentUserResult> {
  return resolveCurrentIdentity();
}

/**
 * `resolveClerkCurrentUser()` narrowed to just `publicMetadata.role` — the
 * shape the admin/demo/event-member gates below actually need.
 */
export async function resolveClerkAdminRole(): Promise<ClerkAdminRoleResult> {
  const result = await resolveClerkCurrentUser();
  if (result.status !== "ok") {
    return result;
  }
  const role =
    result.actor?.id === result.subject ? result.actor.role : undefined;
  return { status: "ok", userId: result.subject, role };
}

/**
 * Fail closed while distinguishing transient identity-provider failure from a confirmed lack of
 * permission. Send outages to /auth-retry so a legitimate user is not told their access was
 * revoked.
 */
export async function redirectFailClosed(
  returnPath: string,
  transientError: boolean
): Promise<never> {
  const identity = getIdentityProvider();
  if (!identity.isConfigured()) {
    redirect("/setup-required");
  }
  if (transientError) {
    redirectToAuthRetry(returnPath);
  }
  // Resolve actor state again because a null subject alone cannot distinguish a confirmed anonymous
  // visitor from an identity-provider outage.
  const result = await identity.resolveActor();
  if (result.status === "unconfigured") {
    redirect("/setup-required");
  }
  if (result.status === "transient_error") {
    redirectToAuthRetry(returnPath);
  }
  if (result.status === "unauthenticated") {
    await redirectToSignIn(returnPath);
  }
  redirect("/unauthorized");
}


/**
 * Choose a safe demo return path from the explicit argument, then request headers, falling back to
 * the event's organizer root.
 */
async function resolveDemoPreviewReturnPath(
  eventSlug: string,
  preferred?: string
): Promise<string> {
  const fallback = `/organizer/events/${eventSlug}`;
  if (preferred && isSafeDemoPreviewNextPath(preferred, eventSlug)) {
    return preferred;
  }
  const fromHeaders = await resolveReturnPath();
  if (fromHeaders && isSafeDemoPreviewNextPath(fromHeaders, eventSlug)) {
    return fromHeaders;
  }
  return fallback;
}

/**
 * Send cold visitors to the explicit demo-preview interstitial for a confirmed demo event. Access
 * is not granted here; the visitor must click Continue before the preview cookie is set.
 */
export async function redirectToDemoPreviewInterstitial(
  eventSlug: string,
  preferredReturnPath?: string
): Promise<never> {
  const nextPath = await resolveDemoPreviewReturnPath(
    eventSlug,
    preferredReturnPath
  );
  redirect(buildDemoPreviewInterstitialPath(eventSlug, nextPath));
}

/**
 * Allow admins full organizer-page access and other visitors read-only preview only with both
 * Event.demoMode and an explicit preview cookie. This page gate does not authorize writes; actions
 * and API routes retain their mutation guards.
 */
export async function requireAdminOrDemoEvent(
  eventSlug: string
): Promise<{ mode: "admin" | "demo"; readOnly: boolean }> {
  let transientError = false;

  // Admin path first when Clerk is configured and the user is an admin.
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
  }

  // Require both persisted demoMode and explicit cookie opt-in before exposing the organizer
  // workspace. Send cold visitors to the public interstitial so merely visiting a demo event never
  // grants preview access.
  let demoModeConfirmed = false;
  try {
    const { prisma } = await import("@/lib/db");
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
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
    // DB / cookie error: fail closed below (demoModeConfirmed stays false).
  }
  if (demoModeConfirmed) {
    return redirectToDemoPreviewInterstitial(eventSlug);
  }

  // Fail closed with the normal admin outcomes, directing transient identity-provider failures to
  // /auth-retry instead of /unauthorized.
  if (!isIdentityProviderConfigured()) {
    redirect("/setup-required");
  }
  return redirectFailClosed(`/organizer/events/${eventSlug}`, transientError);
}

/**
 * Route Handler variant. next/navigation's redirect() has no render
 * boundary to catch it inside an API route, so it won't produce a real
 * HTTP redirect there — Route Handlers need a response-returning check
 * instead. Returns null when authorized; otherwise the NextResponse to
 * return immediately (fail-closed: 503 unconfigured, 401 unauthenticated,
 * 403 wrong role).
 */
export async function requireAdminApi(): Promise<NextResponse | null> {
  const gate = await requireOkIdentityApi();
  if (gate.error) return gate.error;
  const userRole = actorFromResolution(gate.result)?.role;
  if (userRole !== "admin") {
    return errorResponse("ERR_AUTH_002");
  }
  return null;
}

/**
 * Any signed-in actor for API routes that are not role-gated (profile).
 * Identity-unknown is 503 `ERR_AUTH_003`, not 401.
 */
export async function requireAuthenticatedActorApi(): Promise<
  { error: NextResponse; user: null } | { error: null; user: IdentityActor }
> {
  const gate = await requireOkIdentityApi();
  if (gate.error) return { error: gate.error, user: null };
  const user = actorFromResolution(gate.result);
  if (!user) {
    return { error: errorResponse("ERR_AUTH_001"), user: null };
  }
  return { error: null, user };
}

/**
 * Represent unknown identity with a distinct error so callers cannot collapse an outage into the
 * null used for confirmed anonymous visitors.
 */
export class IdentityUnknownError extends Error {
  constructor() {
    super("Identity subject could not be resolved");
    this.name = "IdentityUnknownError";
  }
}

/**
 * Confirmed subject, or `null` when the provider is unconfigured or
 * `auth()` returned a clean `{ userId: null }`.
 *
 * Subject lookup does not fetch a profile. A live `auth()` session still
 * returns its subject when the profile lookup would fail. A throw from
 * {@link IdentityProvider.getSubject} is an auth-infrastructure failure
 * and becomes {@link IdentityUnknownError}. Role and profile gates stay
 * on {@link resolveCurrentIdentity}.
 */
export async function getCurrentSubject(): Promise<string | null> {
  try {
    return await getIdentityProvider().getSubject();
  } catch {
    throw new IdentityUnknownError();
  }
}

async function getCurrentActor(): Promise<IdentityActor | null> {
  return actorFromResolution(await resolveCurrentIdentity());
}

/**
 * Best-effort actor. `null` means there is no confirmed actor (anonymous,
 * unconfigured, identity-unknown, or subject/actor mismatch) — not a
 * sign-in decision. Authorization boundaries must use
 * {@link resolveCurrentIdentity} / {@link requireAuth} /
 * {@link requireAdminApi} so identity-unknown is not a 401 or /sign-in.
 */
export async function getCurrentUser(): Promise<IdentityActor | null> {
  return getCurrentActor();
}
