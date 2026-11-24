/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { redirect } from "next/navigation";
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
 * Subject-only page gate (#1964). A configured provider's
 * {@link IdentityProvider.getSubject} answer is enough: a live subject is
 * returned without a profile lookup, a clean null goes to sign-in, and a
 * thrown subject lookup is identity-unknown. Role and profile gates stay
 * on {@link requireOkIdentity}.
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
 * One full actor resolution for a page that needs the actor, not only
 * the subject (#1964). Confirmed anonymous goes to sign-in, unconfigured
 * to /setup-required, and a transient auth or profile failure to
 * /auth-retry. An `ok` resolution whose actor is missing or does not
 * match the subject fails closed to /unauthorized. Do not follow this
 * with {@link getCurrentUser}: a second resolve can turn that outage
 * into /unauthorized.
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
 * @deprecated Use `requireSiteAdmin` from `@/lib/event-permission` for a
 * site-wide gate, or `requireEventPermission` when the call is about one
 * event (#348). Behavior is unchanged. This remains the implementation
 * those helpers call so existing `@/lib/auth` mocks keep controlling the
 * outcome. It is not a const alias of `requireSiteAdmin`: that binding
 * would recurse.
 */
export async function requireAdmin() {
  return requireRole("admin");
}

/**
 * Onsite check-in staff gate (#5). Allows `checkin` role or admin.
 * Does NOT grant general organizer access — only the check-in surface
 * and check-in mutations should call this.
 */
export async function requireCheckinOrAdmin(returnPath?: string) {
  const result = await requireOkIdentity(returnPath);
  const userRole = actorFromResolution(result)?.role;
  if (userRole !== "checkin" && userRole !== "admin") {
    redirect("/unauthorized");
  }
  return result.subject;
}

/**
 * Staff check-in home gate with Demo Mode preview (#1116).
 * Real checkin/admin users get full access; demo-session visitors may view
 * when at least one demoMode event exists (read-only index of demo events).
 * Never authorizes check-in mutations.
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
  // Identity-unknown is not a confirmed anonymous visitor — /sign-in can
  // loop if a live session exists (#1964). Confirmed signed-in non-staff
  // still go to /unauthorized (#1175).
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
 * Sitewide organizer events list gate with Demo Mode preview (#1116).
 * Admins get the full catalog; demo-session visitors see only demoMode events.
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
  // Identity-unknown is not a confirmed anonymous visitor — /sign-in can
  // loop if a live session exists (#1964). Confirmed signed-in non-admin
  // still go to /unauthorized (#1174).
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
 * Sponsor portal gate with Demo Mode preview (#1116).
 * Linked sponsors / admins keep full access; demo-session visitors may view
 * only EventSponsors whose event has demoMode === true (read-only).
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

export async function requireCheckinOrAdminApi(): Promise<NextResponse | null> {
  const gate = await requireOkIdentityApi();
  if (gate.error) return gate.error;
  const userRole = actorFromResolution(gate.result)?.role;
  if (userRole !== "checkin" && userRole !== "admin") {
    return errorResponse("ERR_AUTH_002");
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
 * `auth()` (local JWT check) + a resilient fetch of the signed-in user's
 * full Clerk profile (#920).
 *
 * ## Why a naive retry doesn't work
 *
 * A first fix attempt (PR #944) retried by calling `currentUser()` a second
 * time on a thrown error. Cross-vendor review caught that this is
 * ineffective in production: `currentUser()` calls `fetch()` internally,
 * and Next.js's Request Memoization
 * (`next/dist/esm/server/lib/dedupe-fetch.js`) caches the **promise
 * itself**, keyed by exact request method + headers + mode + redirect +
 * credentials + referrer/referrerPolicy + integrity for a given URL
 * (confirmed by reading that file directly — it deliberately excludes only
 * the `cache` option from the key, so an explicit `no-store` fetch would
 * NOT bypass it either). A second call to `currentUser()` within the same
 * render reuses the exact same URL + headers as the first, so it replays
 * the FIRST call's cached rejection instead of issuing a fresh network
 * request — the retry never actually reaches Clerk again.
 *
 * Retrying via `clerkClient().users.getUser(userId)` would not help either:
 * reading `@clerk/nextjs`'s own `currentUser()` source
 * (`node_modules/@clerk/nextjs/dist/esm/app-router/server/currentUser.js`)
 * shows it literally calls `clerkClient().users.getUser(userId)` under the
 * hood — same endpoint (`GET /v1/users/{userId}`), same cache key, same
 * dedup collision.
 *
 * ## The actual fix
 *
 * The retry instead calls `clerkClient().users.getUserList({ userId: [id],
 * limit: 1 })` — a genuinely different Clerk Backend API endpoint
 * (`GET /v1/users?user_id[]=...`, a list-filtered-by-id call, vs.
 * `GET /v1/users/{userId}`, a get-by-id call). Next's dedup cache is keyed
 * per exact URL, so this is a real cache miss and a real fresh network
 * request reaches Clerk. Both attempts are wrapped in a short timeout so a
 * hung Clerk call can't blow the page-render budget — `Promise.race` bounds
 * *this function's own wait*, but the installed Clerk SDK exposes no
 * `AbortSignal` on either call, so a timed-out request is not cancelled and
 * may still resolve/reject in the background after we've moved on. That
 * background settlement is exactly what makes attempt 2 safe to call from
 * more than one gate in the same render (see {@link getEventMemberAccess}):
 * if attempt 1 already made real progress before timing out, or attempt 2
 * already completed once with a real answer, Next's memoization replays
 * that same settled promise for a second caller instead of opening a new
 * connection — so the fix doesn't multiply outstanding requests, but the
 * lack of cancellation is a known, accepted limitation of the current
 * `@clerk/backend` version, not silently ignored.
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
 * Shared fail-closed redirect for the admin/demo/event-member gates below.
 * `transientError` distinguishes "Clerk's API genuinely could not be
 * reached after a real retry" (#920) from "we got a clean answer and it
 * wasn't admin" — the former sends the visitor to `/auth-retry` (a
 * "temporary hiccup, try again" page) instead of `/unauthorized`, so a
 * legitimate admin hitting a transient blip isn't told they lack access.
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
  // Re-resolve rather than treating getSubject()'s null as anonymous:
  // null cannot distinguish a clean visitor from an outage (#1964).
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
 * Best-effort organizer return path for the demo-preview interstitial (#1068).
 * Prefers an explicit path, then request headers; falls back to the event root.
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
 * Cold visitor on a confirmed demoMode event: send them to the explicit
 * click-through interstitial instead of Clerk sign-in (#1068). Never grants
 * access here — the cookie is set only after the visitor clicks Continue.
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
 * Event-scoped page gate for organizer views: real admins get full access;
 * non-admins may VIEW only when Event.demoMode is true AND an explicit
 * demo-preview session cookie is active (#387). Anonymous visitors without
 * that opt-in never see the organizer workspace. Fail-closed otherwise.
 * Does NOT authorize mutations — server actions and API routes must keep
 * requireAdmin / requireAdminApi.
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

  // Demo path: DB must confirm demoMode AND the visitor must have opted
  // into demo preview (UI-only session cookie). Never auto-grant on mere
  // presence of demoMode — that exposed the organizer workspace to every
  // anonymous visitor on the demo event (#387).
  // Cold visitors on a confirmed demoMode event go to the public interstitial
  // (#1068) instead of Clerk sign-in — still no access until click-through.
  let demoModeConfirmed = false;
  try {
    const { prisma } = await import("@/lib/db");
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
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
    // DB / cookie error: fail closed below (demoModeConfirmed stays false).
  }
  if (demoModeConfirmed) {
    return redirectToDemoPreviewInterstitial(eventSlug);
  }

  // Fail closed — identical outcomes to requireAdmin on failure, except a
  // transient identity-provider failure lands on /auth-retry instead of
  // /unauthorized (#920).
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
 * Thrown by {@link getCurrentSubject} when identity is unknown. Distinct
 * from a confirmed anonymous `null` so callers cannot collapse an outage
 * into unauthenticated state (#1964).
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
