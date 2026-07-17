/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { requireRole } from "@/lib/auth";
import { RoleStub } from "@/components/role-stub";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Sponsor Portal",
  robots: { index: false, follow: false },
};

export default async function SponsorPage() {
  await requireRole("sponsor");

  return (
    <RoleStub
      role="Sponsor"
      title="Welcome, sponsor"
      description="Your sponsor dashboard is under construction. Soon you'll manage your booth, benefits, and leads here."
      comingSoon={[
        "Sponsorship package and benefit tracking",
        "Logo and collateral uploads",
        "Booth staff registration",
        "Lead retrieval and reporting",
      ]}
    />
  );
}
