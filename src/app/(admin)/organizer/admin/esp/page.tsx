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
import {
  espConfigFingerprintKey,
  getSiteIntegrationSettingsForAdmin,
} from "@/lib/site-integration-settings";
import SiteEspSettingsClient from "./site-esp-settings-client";

export const metadata = {
  title: "ESP (email service providers)",
  robots: { index: false, follow: false },
};

/**
 * Site-admin hub for ESP (#728 / #658).
 *
 * Model after #658:
 * - Beehiiv (and similar) API keys remain deployment-global env vars.
 * - Provider binding (espProvider / espListId / espEnabled) and the optional
 *   webinar API key live on SiteIntegrationSettings (singleton), not per event.
 * - Event ESP pages are read-only status + per-event field mapping / sync.
 * - Access is site-admin only (`requireAdmin()`).
 */
export default async function AdminEspPage() {
  await requireAdmin();

  const apiKeyStatus = getBeehiivApiKeyStatus();
  const connectionStatus = getBeehiivEnvConnectionStatus();
  const resolved = await getSiteIntegrationSettingsForAdmin();

  const events = await prisma.event.findMany({
    orderBy: [{ startDate: "desc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      startDate: true,
    },
  });

  const divergenceGroups =
    resolved.status === "divergent"
      ? resolved.groups.map((g) => ({
          fingerprintKey: espConfigFingerprintKey(g.fingerprint),
          espEnabled: g.fingerprint.espEnabled,
          espProvider: g.fingerprint.espProvider,
          espListId: g.fingerprint.espListId,
          hasWebinarApiKey: g.fingerprint.hasWebinarApiKey,
          events: g.events,
        }))
      : [];

  const initial =
    resolved.status === "ready" && resolved.settings
      ? {
          espEnabled: resolved.settings.espEnabled,
          espProvider: resolved.settings.espProvider,
          espListId: resolved.settings.espListId,
          webinarApiKeyConfigured: resolved.settings.webinarApiKeyConfigured,
          webinarApiKeyLast4: resolved.settings.webinarApiKeyLast4,
        }
      : resolved.status === "empty"
        ? {
            espEnabled: false,
            espProvider: null as string | null,
            espListId: null as string | null,
            webinarApiKeyConfigured: false,
            webinarApiKeyLast4: null as string | null,
          }
        : null;

  const mode =
    resolved.status === "divergent"
      ? ("divergent" as const)
      : resolved.status === "ready"
        ? ("ready" as const)
        : ("empty" as const);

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
          Deployment-wide email provider binding and optional webinar API key.
          Platform credentials (Beehiiv API key) stay in the deployment
          environment. Event workspaces show this binding read-only.
        </p>
      </div>

      <SiteEspSettingsClient
        mode={mode === "divergent" ? "divergent" : mode === "ready" ? "ready" : "empty"}
        initial={initial}
        divergenceGroups={divergenceGroups}
        apiKeyLabel={apiKeyStatus.label}
        apiKeyConfigured={apiKeyStatus.configured}
        initialConnectionStatus={connectionStatus}
        autoBackfilled={
          resolved.status === "ready" ? resolved.autoBackfilled : false
        }
      />

      <section aria-labelledby="esp-events-heading" className="mt-10">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <h2
            id="esp-events-heading"
            className="text-sm font-semibold uppercase tracking-wide text-gray-400"
          >
            Event sync dashboards
          </h2>
          <p className="text-xs text-gray-500">
            {events.length} events · binding is deployment-wide
          </p>
        </div>
        <p className="mb-4 text-sm text-gray-500">
          Per-event field mapping, signup-flow routing, and bulk sync remain on
          each event&apos;s ESP page. Provider / list ID editing moved here.
        </p>

        {events.length === 0 ? (
          <p className="rounded-lg border border-dashed border-gray-700 bg-gray-900/40 px-4 py-8 text-center text-sm text-gray-500">
            No events yet. Create an event to open its sync dashboard.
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
                  <span className="text-sm text-blue-400">
                    Sync dashboard →
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
