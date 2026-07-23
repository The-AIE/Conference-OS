/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { requireRole } from "@/lib/auth";
import { RoleStub } from "@/components/role-stub";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Speaker Portal",
  robots: { index: false, follow: false },
};

export default async function SpeakerPage() {
  await requireRole("speaker");

  return (
    <RoleStub
      role="Speaker"
      title="Welcome, speaker"
      description="Your speaker dashboard is under construction. Soon you'll manage your talks, travel, and session logistics here. When your session is published, open your public profile and use the I'm speaking kit for social cards and copy."
      comingSoon={[
        "Your accepted sessions and schedule slots",
        "Slide and recording uploads",
        "Speaker communications and reminders",
        "Bio and headshot management",
        "Direct link to your I'm speaking share kit",
      ]}
    />
  );
}
