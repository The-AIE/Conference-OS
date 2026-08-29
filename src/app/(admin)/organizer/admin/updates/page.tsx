/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import Link from "next/link";
import { requireAuthorized } from "@/lib/authz";
import { getInstallUpdateStatus } from "@/lib/install-updates";
import UpdatesClient from "./updates-client";

export const metadata: Metadata = {
  title: "Updates",
  description:
    "See this install's running version and apply a one-button update to the blessed release.",
  robots: { index: false, follow: false },
};

/**
 * Admin-only Updates panel (#1096).
 *
 * Novice path for pinned customer installs: show running vs blessed
 * version, skew, changelog, and a single Update action that reuses the
 * existing pin-branch + Vercel READY-only alias-swap safety model.
 */
export default async function AdminUpdatesPage() {
  await requireAuthorized("organizer:admin");
  const status = await getInstallUpdateStatus();

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-400">
          <Link
            href="/organizer/admin"
            className="hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            Site administration
          </Link>
          {" · "}
          Platform
        </p>
        <h1 className="mt-1 text-3xl font-bold text-white">Updates</h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          What this install is running, whether a blessed release is waiting,
          and one button to apply it. A failed build leaves the previous
          version serving.
        </p>
      </div>

      <UpdatesClient initialStatus={status} />
    </div>
  );
}
