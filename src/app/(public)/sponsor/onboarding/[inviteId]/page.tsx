/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { notFound, redirect } from "next/navigation";
import { getCurrentUser, requireAuth } from "@/lib/auth";
import {
  decideRedeem,
  isPartnerOnboardingWizardEnabled,
} from "@/lib/partner-onboarding-core";
import { loadOnboardingWizard } from "@/lib/partner-onboarding-server";
import PartnerOnboardingWizard from "./wizard-client";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Partner onboarding",
  robots: { index: false, follow: false },
};

interface PageProps {
  params: Promise<{ inviteId: string }>;
}

export default async function PartnerOnboardingWizardPage({ params }: PageProps) {
  if (!isPartnerOnboardingWizardEnabled()) {
    redirect("/setup-required");
  }

  const { inviteId } = await params;
  const returnPath = `/sponsor/onboarding/${inviteId}`;
  await requireAuth(returnPath);
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");

  const invite = await loadOnboardingWizard(inviteId);
  if (!invite) notFound();

  const decision = decideRedeem({
    invite: {
      status: invite.status,
      email: invite.email,
      sponsorId: invite.sponsorId,
      expiresAt: invite.expiresAt,
    },
    sessionEmail: user.email,
    sessionPresent: true,
    now: new Date(),
    ticketPresented: false,
  });
  if (!decision.ok) {
    return (
      <main className="mx-auto w-full max-w-lg flex-1 px-4 py-16">
        <h1 className="text-2xl font-bold text-gray-900">Invitation unavailable</h1>
        <p className="mt-3 text-sm text-gray-700">{decision.message}</p>
      </main>
    );
  }

  if (user.role !== "sponsor" && user.role !== "admin") {
    redirect("/unauthorized");
  }

  return (
    <PartnerOnboardingWizard
      inviteId={invite.id}
      companyName={invite.sponsor.companyName}
      website={invite.sponsor.website ?? ""}
      description={invite.sponsor.description ?? ""}
      logoUrl={invite.sponsor.logoUrl ?? invite.eventSponsor?.logoUrl ?? ""}
      eventName={invite.eventSponsor?.event.name ?? null}
      eventId={invite.eventSponsor?.event.id ?? null}
      tierName={invite.eventSponsor?.tier.name ?? null}
      step={invite.wizardStep}
      contacts={invite.sponsor.contacts.map((c) => ({
        id: c.id,
        name: c.name,
        email: c.email,
        role: c.role,
        isPrimary: c.isPrimary,
        createdAt: c.createdAt,
      }))}
      completed={Boolean(invite.completedAt)}
    />
  );
}
