/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  getBeehiivApiKeyStatus,
  getBeehiivEnvConnectionStatus,
} from "@/lib/esp/beehiiv-connection";

export const metadata = {
  title: "ESP (email service providers)",
  robots: { index: false, follow: false },
};

/**
 * Site-admin hub for ESP (#728).
 *
 * Model:
 * - API keys / provider credentials are deployment-global (env).
 * - Per-event fields (espEnabled, espProvider, espListId) select which list
 *   an event syncs into — still configured on the event, but only by admins.
 */
export default async function AdminEspPage() {
  await requireAdmin();

  const apiKeyStatus = getBeehiivApiKeyStatus();
  const connectionStatus = getBeehiivEnvConnectionStatus();

  const events = await prisma.event.findMany({
    orderBy: [{ startDate: "desc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      startDate: true,
      espEnabled: true,
      espProvider: true,
      espListId: true,
    },
  });

  const enabledCount = events.filter((e) => e.espEnabled).length;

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
          Platform integrations
        </p>
        <h1 className="mt-1 text-3xl font-bold text-white">
          ESP (email service providers)
        </h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          Platform-level email provider credentials live in the deployment
          environment. Enablement and list/publication IDs are per event and
          only editable by platform administrators — not from the organizer
          event sidebar.
        </p>
      </div>

      <section
        aria-labelledby="esp-platform-heading"
        className="mb-8 rounded-xl border border-gray-700 bg-gray-800/60 p-5"
      >
        <h2
          id="esp-platform-heading"
          className="text-sm font-semibold uppercase tracking-wide text-gray-400"
        >
          Platform (deployment)
        </h2>
        <dl className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
              Beehiiv API key
            </dt>
            <dd className="mt-1 text-sm text-gray-200">{apiKeyStatus.label}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
              Env connection status
            </dt>
            <dd className="mt-1 text-sm text-gray-200">
              <span
                className={
                  connectionStatus === "connected"
                    ? "text-green-400"
                    : connectionStatus === "error"
                      ? "text-red-400"
                      : "text-gray-300"
                }
              >
                {connectionStatus === "connected"
                  ? "Connected"
                  : connectionStatus === "error"
                    ? "Error"
                    : "Not configured"}
              </span>
            </dd>
          </div>
        </dl>
        <p className="mt-4 text-xs leading-5 text-gray-500">
          Secrets never appear on this page. Set{" "}
          <code className="rounded bg-gray-900 px-1.5 py-0.5 text-[11px] text-gray-300">
            BEEHIIV_API_KEY
          </code>{" "}
          (and optional related vars) in the deployment environment only.
        </p>
      </section>

      <section aria-labelledby="esp-events-heading">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <h2
            id="esp-events-heading"
            className="text-sm font-semibold uppercase tracking-wide text-gray-400"
          >
            Per-event configuration
          </h2>
          <p className="text-xs text-gray-500">
            {enabledCount} enabled · {events.length} events
          </p>
        </div>

        {events.length === 0 ? (
          <p className="rounded-lg border border-dashed border-gray-700 bg-gray-900/40 px-4 py-8 text-center text-sm text-gray-500">
            No events yet. Create an event, then configure its ESP list here.
          </p>
        ) : (
          <ul className="divide-y divide-gray-800 overflow-hidden rounded-xl border border-gray-700 bg-gray-800/40">
            {events.map((event) => (
              <li key={event.id}>
                <Link
                  href={`/organizer/events/${event.slug}/esp`}
                  className="flex flex-col gap-2 px-4 py-4 transition-colors hover:bg-gray-800/80 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-white">
                      {event.name}
                    </p>
                    <p className="mt-0.5 text-xs text-gray-500">
                      {event.slug} · {event.status}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span
                      className={
                        event.espEnabled
                          ? "rounded-full border border-green-500/30 bg-green-500/10 px-2 py-0.5 text-green-300"
                          : "rounded-full border border-gray-600 bg-gray-900/50 px-2 py-0.5 text-gray-400"
                      }
                    >
                      {event.espEnabled ? "Enabled" : "Disabled"}
                    </span>
                    <span className="text-gray-400">
                      {event.espProvider ?? "No provider"}
                    </span>
                    {event.espListId ? (
                      <span
                        className="max-w-[12rem] truncate font-mono text-gray-500"
                        title={event.espListId}
                      >
                        {event.espListId}
                      </span>
                    ) : null}
                    <span className="text-blue-400">Configure →</span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
