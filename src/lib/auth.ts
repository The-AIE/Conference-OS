/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";

export type UserRole = "admin" | "speaker" | "sponsor" | "attendee" | "reviewer" | "promoter";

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

export async function requireAuth() {
  if (!isClerkConfigured) {
    redirect("/setup-required");
  }
  const { auth } = await import("@clerk/nextjs/server");
  const { userId } = await auth();
  if (!userId) {
    redirect("/sign-in");
  }
  return userId;
}

export async function requireRole(role: UserRole) {
  if (!isClerkConfigured) {
    redirect("/setup-required");
  }
  const { auth, currentUser } = await import("@clerk/nextjs/server");
  const { userId } = await auth();
  if (!userId) {
    redirect("/sign-in");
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
  return userId;
}

export async function requireAdmin() {
  return requireRole("admin");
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
    return NextResponse.json({ error: "Setup required" }, { status: 503 });
  }
  const { auth, currentUser } = await import("@clerk/nextjs/server");
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const user = await currentUser();
  const userRole = (user?.publicMetadata as { role?: string })?.role;
  if (userRole !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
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
