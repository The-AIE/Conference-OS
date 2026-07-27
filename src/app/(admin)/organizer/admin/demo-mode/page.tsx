/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { DEMO_ROLE_LABELS, DEMO_ROLES } from "@/lib/demo-mode";
import DemoModeAdminClient from "./demo-mode-admin-client";

export const metadata = {
  title: "Demo Mode",
  robots: { index: false, follow: false },
};

/**
 * Site-admin hub for Demo Mode (#741).
 *
 * Model:
 * - Enable/disable is platform-admin only (`requireAdmin`), not an organizer
 *   event-settings toggle.
 * - `Event.demoMode` stays per-event (no schema change); discovery (`/?demo`)
 *   and mutation guards still key off this flag.
 * - Role set: organizer / staff / volunteer / sponsor / attendee, each with a
 *   default-profile deep link from the admin UI and public demo selector.
 */
export default async function AdminDemoModePage() {
  await requireAdmin();

  const events = await prisma.event.findMany({
    orderBy: [{ startDate: "desc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      startDate: true,
      demoMode: true,
    },
  });

  const rows = events.map((event) => ({
    id: event.id,
    name: event.name,
    slug: event.slug,
    status: event.status,
    startDate: event.startDate.toISOString(),
    demoMode: event.demoMode === true,
  }));

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-400">
          <Link
            href="/organizer/admin"
            className="hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            Site administration
          </Link>
          {" · "}
          Platform demos
        </p>
        <h1 className="mt-1 text-3xl font-bold text-white">Demo Mode</h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          Demo Mode is a platform capability for product previews — not an
          organizer-facing event setting. Toggle per event here, then open each
          persona&apos;s default profile (read-only). Public visitors still
          opt in via{" "}
          <code className="rounded bg-gray-800 px-1.5 py-0.5 text-xs text-gray-300">
            /?demo
          </code>{" "}
          or the event opt-in banner (#387).
        </p>
      </div>

      <section
        aria-labelledby="demo-roles-heading"
        className="mb-8 rounded-xl border border-gray-700 bg-gray-800/60 p-5"
      >
        <h2
          id="demo-roles-heading"
          className="text-sm font-semibold uppercase tracking-wide text-gray-400"
        >
          Demo personas
        </h2>
        <ul className="mt-3 flex flex-wrap gap-2">
          {DEMO_ROLES.map((role) => (
            <li
              key={role}
              className="rounded-full border border-blue-500/30 bg-blue-500/10 px-3 py-1 text-xs font-medium text-blue-200"
              data-demo-role={role}
            >
              {DEMO_ROLE_LABELS[role]}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs leading-5 text-gray-500">
          Each enabled event exposes default-profile links for these roles.
          Demo never grants authentication or mutation rights.
        </p>
      </section>

      <DemoModeAdminClient initialEvents={rows} />
    </div>
  );
}
