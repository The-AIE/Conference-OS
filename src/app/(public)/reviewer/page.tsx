/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { requireRole } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { RoleStub } from "@/components/role-stub";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Reviewer Portal",
  robots: { index: false, follow: false },
};

export default async function ReviewerPage() {
  const userId = await requireRole("reviewer");

  // CfpScore already exists in the schema — show a trivial count of this
  // reviewer's submitted scores. Non-fatal: the stub renders without the
  // stat if the query fails.
  let stat: { value: number; label: string } | null = null;
  try {
    const count = await prisma.cfpScore.count({
      where: { reviewerClerkId: userId },
    });
    stat = { value: count, label: "CFP reviews you've scored" };
  } catch {
    stat = null;
  }

  return (
    <RoleStub
      role="Reviewer"
      title="Welcome, reviewer"
      description="Your review dashboard is under construction. Soon you'll find your assigned CFP submissions and scoring queue here."
      comingSoon={[
        "Assigned CFP submissions queue",
        "Scoring and notes interface",
        "Review progress across the committee",
        "Conflict-of-interest flags",
      ]}
      stat={stat}
    />
  );
}
