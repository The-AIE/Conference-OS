/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { buildSignInUrl } from "@/lib/auth-redirect";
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
  // Admin path first when Clerk is configured and the user is an admin.
  if (isClerkConfigured) {
    try {
      const { auth, currentUser } = await import("@clerk/nextjs/server");
      const { userId } = await auth();
      if (userId) {
        const user = await currentUser();
        const userRole = (user?.publicMetadata as { role?: string })?.role;
        if (userRole === "admin") {
          return { mode: "admin", readOnly: false };
        }
      }
    } catch {
      // Fall through to demo check / fail-closed — never grant on error.
    }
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

  // Fail closed — identical outcomes to requireAdmin on failure.
  if (!isClerkConfigured) {
    redirect("/setup-required");
  }
  const { auth } = await import("@clerk/nextjs/server");
  const { userId } = await auth();
  if (!userId) {
    await redirectToSignIn(`/organizer/events/${eventSlug}`);
  }
  redirect("/unauthorized");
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
