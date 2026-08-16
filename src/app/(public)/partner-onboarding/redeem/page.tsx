/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Suspense } from "react";
import { redirect } from "next/navigation";
import PartnerOnboardingRedeemClient from "./redeem-client";
import { isPartnerOnboardingWizardEnabled } from "@/lib/partner-onboarding-core";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Partner invitation",
  robots: { index: false, follow: false },
};

export default function PartnerOnboardingRedeemPage() {
  if (!isPartnerOnboardingWizardEnabled()) {
    redirect("/setup-required");
  }

  return (
    <main className="mx-auto flex min-h-[60vh] w-full max-w-lg flex-1 flex-col justify-center px-4 py-16">
      <Suspense fallback={<p className="text-sm text-gray-600">Opening invitation…</p>}>
        <PartnerOnboardingRedeemClient />
      </Suspense>
    </main>
  );
}
