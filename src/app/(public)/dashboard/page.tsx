/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { buildSignInUrl } from "@/lib/auth-redirect";
import { resolvePostSignInPath } from "@/lib/authz";

// Role-aware post-login landing (#420). Clerk's sign-in/sign-up fallback
// redirect points here; this page reads the role from publicMetadata (via
// getCurrentUser(), which uses currentUser() — NEVER sessionClaims.metadata,
// see src/lib/auth.ts) and fans out via resolvePostSignInPath.
export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const user = await getCurrentUser();

  // Null when unauthenticated OR Clerk unconfigured; /sign-in itself
  // redirects to /setup-required in the unconfigured case.
  if (!user) {
    redirect(buildSignInUrl("/dashboard"));
  }

  // Attendee / unrecognized role → attendee default (/profile hub).
  redirect(resolvePostSignInPath(user.role));
}
