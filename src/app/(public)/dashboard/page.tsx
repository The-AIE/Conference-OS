/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { buildSignInUrl } from "@/lib/auth-redirect";

// Role-aware post-login landing. Clerk's sign-in/sign-up fallback redirect
// points here; this page reads the role from publicMetadata (via
// getCurrentUser(), which uses currentUser() — NEVER sessionClaims.metadata,
// see src/lib/auth.ts) and fans out to the right portal.
export const dynamic = "force-dynamic";

const ROLE_DESTINATIONS: Record<string, string> = {
  admin: "/organizer",
  speaker: "/speaker",
  sponsor: "/sponsor",
  reviewer: "/reviewer",
  promoter: "/promoter",
};

export default async function DashboardPage() {
  const user = await getCurrentUser();

  // Null when unauthenticated OR Clerk unconfigured; /sign-in itself
  // redirects to /setup-required in the unconfigured case.
  if (!user) {
    redirect(buildSignInUrl("/dashboard"));
  }

  // Attendee (the getCurrentUser() default when no role is set) and any
  // unrecognized role land on the profile page.
  redirect(ROLE_DESTINATIONS[user.role] ?? "/profile");
}
