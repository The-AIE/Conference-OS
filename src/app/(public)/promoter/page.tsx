/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { getCurrentUser, requireRole } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { RoleStub } from "@/components/role-stub";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Promoter Portal",
  robots: { index: false, follow: false },
};

export default async function PromoterPage() {
  await requireRole("promoter");

  // PromoterReport already exists in the schema (keyed by promoterEmail, not
  // Clerk id) — show a trivial count of reports sent to this user's email.
  // Non-fatal: the stub renders without the stat if the query fails.
  let stat: { value: number; label: string } | null = null;
  try {
    const user = await getCurrentUser();
    if (user?.email) {
      const count = await prisma.promoterReport.count({
        where: { promoterEmail: user.email },
      });
      stat = { value: count, label: "Reports shared with you" };
    }
  } catch {
    stat = null;
  }

  return (
    <RoleStub
      role="Promoter"
      title="Welcome, promoter"
      description="Your promoter dashboard is under construction. Soon you'll find registration and ticket-sales reports for the events you promote here."
      comingSoon={[
        "Registration and ticket-sales summaries",
        "Shareable report links",
        "Promo code performance",
        "Audience reach tracking",
      ]}
      stat={stat}
    />
  );
}
