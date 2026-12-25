/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from "next/link";
import { redirect } from "next/navigation";
import { requirePageActor } from "@/lib/auth";
import { resolvePostSignInPath } from "@/lib/authz";
import { portalMemberships } from "@/lib/portal-memberships";
import { getProfilePortalSections } from "@/lib/profile-role-sections";
import { RolePortalCards } from "../profile/role-portal-cards";

// Resolve the post-login destination from the authenticated actor once. Do not use
// sessionClaims or a second best-effort identity lookup after the gate.
export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const user = await requirePageActor("/dashboard");
  const home = resolvePostSignInPath(user.role);
  if (user.role !== "sponsor" && user.role !== "speaker" && user.role !== "reviewer") {
    redirect(home);
  }

  const links = await portalMemberships(user);
  const hasHome = links.some(link =>
    link.kind === user.role && (link.kind !== "reviewer" || link.href === home)
  );
  if (hasHome) redirect(home);

  // Profile visits can claim records. Event queues can link an invitation.
  // Neither should happen just because a role lookup failed or has no home.
  const sections = getProfilePortalSections(user.role, links);
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6">
      <h1 className="text-3xl font-bold tracking-tight text-gray-900">
        Choose where to go
      </h1>
      <p className="mt-3 text-gray-700">
        {sections.length
          ? "Open a portal below or visit your profile."
          : "No portal is available right now. Check your account or try again later."}
      </p>
      <RolePortalCards sections={sections} />
      <div className="mt-8 border-t border-gray-200 pt-6">
        <Link
          href="/profile"
          prefetch={false}
          className="inline-flex min-h-11 items-center font-semibold text-[#0055FF] hover:underline"
        >
          Open your profile
        </Link>
        <p className="text-sm text-gray-600">
          Opening your profile can link registrations and proposals to your account
          using your verified email addresses.
        </p>
      </div>
    </main>
  );
}
