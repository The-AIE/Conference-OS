/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser, requireAuth } from "@/lib/auth";
import { requireBoundInvite } from "@/lib/partner-onboarding-server";
import { prisma } from "@/lib/db";
import { wizardPathForInvite } from "@/lib/partner-onboarding-core";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Partner onboarding",
  robots: { index: false, follow: false },
};

export default async function PartnerOnboardingIndexPage() {
  await requireAuth("/sponsor/onboarding");
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");

  const invites = user.email
    ? await prisma.partnerOnboardingInvite.findMany({
        where: {
          status: "REDEEMED",
          completedAt: null, revokedAt: null, expiresAt: { gt: new Date() },
          clerkUserId: user.id,
        },
        select: { id: true },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      })
    : [];

  for (const invite of invites) {
    if ((await requireBoundInvite(invite.id, user)).ok) redirect(wizardPathForInvite(invite.id));
  }

  return (
    <main className="mx-auto w-full max-w-lg flex-1 px-4 py-16">
      <h1 className="text-2xl font-bold text-gray-900">Partner onboarding</h1>
      <p className="mt-3 text-sm text-gray-600">
        No invitation is linked to this account. Ask the organizer to send a
        new onboarding link for your company.
      </p>
      <Link href="/sponsor" className="mt-6 inline-block text-sm font-semibold text-[#0055FF]">
        Go to sponsor portal
      </Link>
    </main>
  );
}
