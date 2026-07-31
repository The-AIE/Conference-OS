/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import type { User as ClerkBackendUser } from "@clerk/nextjs/server";
import { buildSignInUrl, normalizeReturnPath } from "@/lib/auth-redirect";
import { errorResponse } from "@/lib/errors";
import { assertClerkProductionKeys } from "@/lib/clerk-production-keys";

// Production hard-assert: refuse Clerk development keys (issue #120).
// No-op for local/preview/staging. See docs/runbooks/issue-120-clerk-production-keys.md.
assertClerkProductionKeys();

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
export const isClerkConfigured = Boolean(
  process.env.CLERK_SECRET_KEY &&
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY &&
    !process.env.CLERK_SECRET_KEY.includes("placeholder") &&
    !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.includes("placeholder")
);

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

export async function requireAuth(returnPath?: string) {
  if (!isClerkConfigured) {
    redirect("/setup-required");
  }
  const { auth } = await import("@clerk/nextjs/server");
  const { userId } = await auth();
  if (!userId) {
    await redirectToSignIn(returnPath);
  }
  return userId!;
}

export async function requireRole(role: UserRole, returnPath?: string) {
  if (!isClerkConfigured) {
    redirect("/setup-required");
  }
  const { auth, currentUser } = await import("@clerk/nextjs/server");
  const { userId } = await auth();
  if (!userId) {
    await redirectToSignIn(returnPath);
  }

  // Read the role straight off the user object rather than
  // sessionClaims.metadata — the latter only exists if the Clerk
  // instance's session token has been manually customized (Dashboard →
  // Sessions → Customize session token → add {"metadata":
  // "{{user.public_metadata}}"}). Reading via currentUser() works
  // out of the box with zero dashboard configuration required.
  const user = await currentUser();
  const userRole = (user?.publicMetadata as { role?: string })?.role;
  if (userRole !== role && userRole !== "admin") {
    redirect("/unauthorized");
  }
  return userId!;
}

export async function requireAdmin() {
  return requireRole("admin");
}

/**
 * Onsite check-in staff gate (#5). Allows `checkin` role or admin.
 * Does NOT grant general organizer access — only the check-in surface
 * and check-in mutations should call this.
 */
export async function requireCheckinOrAdmin(returnPath?: string) {
  if (!isClerkConfigured) {
    redirect("/setup-required");
  }
  const { auth, currentUser } = await import("@clerk/nextjs/server");
  const { userId } = await auth();
  if (!userId) {
    await redirectToSignIn(returnPath);
  }

  const user = await currentUser();
  const userRole = (user?.publicMetadata as { role?: string })?.role;
  if (userRole !== "checkin" && userRole !== "admin") {
    redirect("/unauthorized");
  }
  return userId!;
}

/**
 * Route Handler variant of requireCheckinOrAdmin. Returns null when
 * authorized; otherwise the NextResponse to return immediately.
 */
export async function requireCheckinOrAdminApi(): Promise<NextResponse | null> {
  if (!isClerkConfigured) {
    return errorResponse("ERR_AUTH_003");
  }
  const { auth, currentUser } = await import("@clerk/nextjs/server");
  const { userId } = await auth();
  if (!userId) {
    return errorResponse("ERR_AUTH_001");
  }
  const user = await currentUser();
  const userRole = (user?.publicMetadata as { role?: string })?.role;
  if (userRole !== "checkin" && userRole !== "admin") {
    return errorResponse("ERR_AUTH_002");
  }
  return null;
}

/**
 * How long a single Clerk attempt (either `currentUser()` or the
 * fallback `users.getUserList()` call) may run before we give up on it and
 * move on. Two attempts worst-case + one short backoff must stay within a
 * ~1-2s page-render budget (#920) — this is a page-render auth check, not a
 * background job.
 */
const CLERK_ATTEMPT_TIMEOUT_MS = 900;
const CLERK_RETRY_BACKOFF_MS = 150;

class ClerkAttemptTimeoutError extends Error {
  constructor() {
    super("Clerk API attempt exceeded its timeout budget");
    this.name = "ClerkAttemptTimeoutError";
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer!: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ClerkAttemptTimeoutError()), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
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
  | { status: "unauthenticated" }
  | { status: "transient_error" };

/**
 * Result of {@link resolveClerkCurrentUser}. `user` is the full Clerk
 * backend `User` object (not just role) so callers that need more than
 * `publicMetadata.role` — e.g. {@link getEventMemberAccess}'s email lookup —
 * get the same dedup-safe retry instead of duplicating it with their own
 * unprotected `currentUser()` call.
 */
export type ClerkCurrentUserResult =
  | { status: "ok"; userId: string; user: ClerkBackendUser | null }
  | { status: "unauthenticated" }
  | { status: "transient_error" };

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
  const { auth, currentUser, clerkClient } = await import(
    "@clerk/nextjs/server"
  );
  const { userId } = await auth();
  if (!userId) {
    return { status: "unauthenticated" };
  }

  // Attempt 1: the normal, single-call path.
  try {
    const user = await withTimeout(currentUser(), CLERK_ATTEMPT_TIMEOUT_MS);
    return { status: "ok", userId, user };
  } catch {
    // Fall through to the dedup-safe retry below.
  }

  await new Promise((resolve) => setTimeout(resolve, CLERK_RETRY_BACKOFF_MS));

  // Attempt 2: a genuinely different endpoint (see docstring above) so
  // Next's per-request fetch memoization cannot replay attempt 1's cached
  // rejection. If another gate already ran this same attempt 2 earlier in
  // this render (identical URL), Next replays ITS settled result here
  // instead of opening a second connection.
  try {
    const client = await clerkClient();
    const { data } = await withTimeout(
      client.users.getUserList({ userId: [userId], limit: 1 }),
      CLERK_ATTEMPT_TIMEOUT_MS
    );
    return { status: "ok", userId, user: data[0] ?? null };
  } catch {
    return { status: "transient_error" };
  }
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
  const role = (result.user?.publicMetadata as { role?: string } | null)
    ?.role;
  return { status: "ok", userId: result.userId, role };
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
  const { auth } = await import("@clerk/nextjs/server");
  const { userId } = await auth();
  if (!userId) {
    await redirectToSignIn(returnPath);
  }
  if (transientError) {
    const safeReturnPath = normalizeReturnPath(returnPath);
    redirect(
      safeReturnPath
        ? `/auth-retry?returnPath=${encodeURIComponent(safeReturnPath)}`
        : "/auth-retry"
    );
  }
  redirect("/unauthorized");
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
  if (isClerkConfigured) {
    const result = await resolveClerkAdminRole();
    if (result.status === "ok" && result.role === "admin") {
      return { mode: "admin", readOnly: false };
    }
    transientError = result.status === "transient_error";
  }

  // Demo path: DB must confirm demoMode AND the visitor must have opted
  // into demo preview (UI-only session cookie). Never auto-grant on mere
  // presence of demoMode — that exposed the organizer workspace to every
  // anonymous visitor on the demo event (#387).
  try {
    const { prisma } = await import("@/lib/db");
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { demoMode: true },
    });
    if (event?.demoMode === true) {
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

  // Fail closed — identical outcomes to requireAdmin on failure, except a
  // transient Clerk-API failure lands on /auth-retry instead of
  // /unauthorized (#920).
  if (!isClerkConfigured) {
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
  if (!isClerkConfigured) {
    return errorResponse("ERR_AUTH_003");
  }
  const { auth, currentUser } = await import("@clerk/nextjs/server");
  const { userId } = await auth();
  if (!userId) {
    return errorResponse("ERR_AUTH_001");
  }
  const user = await currentUser();
  const userRole = (user?.publicMetadata as { role?: string })?.role;
  if (userRole !== "admin") {
    return errorResponse("ERR_AUTH_002");
  }
  return null;
}

/**
 * Returns null when unauthenticated OR when Clerk isn't configured — never a
 * synthetic demo user. Callers must handle null explicitly.
 */
export async function getCurrentUser() {
  if (!isClerkConfigured) {
    return null;
  }
  const { currentUser } = await import("@clerk/nextjs/server");
  const user = await currentUser();
  if (!user) return null;
  const primaryEmail = user.emailAddresses.find(
    (emailAddress) => emailAddress.id === user.primaryEmailAddressId
  );
  const verifiedPrimaryEmail =
    primaryEmail?.verification?.status === "verified"
      ? primaryEmail.emailAddress
      : undefined;
  return {
    id: user.id,
    email: verifiedPrimaryEmail,
    firstName: user.firstName,
    lastName: user.lastName,
    imageUrl: user.imageUrl,
    role: (user.publicMetadata as { role?: string })?.role || "attendee",
  };
}
