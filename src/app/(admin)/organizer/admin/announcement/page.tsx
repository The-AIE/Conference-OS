/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = "force-dynamic";

import Link from "next/link";
import { requireSiteAdmin } from "@/lib/event-permission";
import { readSiteAnnouncement } from "@/lib/site-announcement-write";
import AnnouncementAdminClient from "./announcement-admin-client";

export const metadata = {
  title: "Site announcement",
  robots: { index: false, follow: false },
};

export default async function AdminAnnouncementPage() {
  await requireSiteAdmin();
  const announcement = await readSiteAnnouncement();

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
          Site announcement
        </p>
        <h1 className="mt-1 text-3xl font-bold text-white">Site announcement</h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          An optional strip above the header on every public page, for news that
          should reach every visitor. It stays off until you turn it on. The same
          settings are available over MCP.
        </p>
      </div>
      <AnnouncementAdminClient initial={announcement} />
    </div>
  );
}
