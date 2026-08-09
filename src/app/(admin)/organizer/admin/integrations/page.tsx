/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { Plug } from "lucide-react";

export const metadata = {
  title: "Integrations",
  robots: { index: false, follow: false },
};

/**
 * Site-admin hub for the per-event integrations inventory (#730, #658).
 *
 * Scoped narrowly to what THIS hub actually manages: static, app-level
 * credentials (Resend/Beehiiv/Stripe/Monday API keys) live in
 * deployment env only — this hub never touches those. ESP provider binding
 * and the sealed webinar API key live on SiteIntegrationSettings (see
 * `/organizer/admin/esp`). Slack/Discord webhook URLs stay per-event
 * (deliberate channel override), encrypted at rest via #502 — this page
 * shows connection STATUS only (never webhook URLs).
 *
 * Access: every mutation requires `requireAdmin()`; this page uses the
 * same gate.
 */
export default async function AdminIntegrationsHubPage() {
  await requireAdmin();

  const events = await prisma.event.findMany({
    orderBy: [{ startDate: "desc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      slug: true,
      startDate: true,
      status: true,
      // Status only — never select webhookUrl (credential).
      slackIntegration: {
        select: { enabled: true },
      },
      discordIntegration: {
        select: { enabled: true },
      },
    },
  });

  const slackConnected = events.filter((e) => e.slackIntegration !== null);
  const discordConnected = events.filter((e) => e.discordIntegration !== null);

  return (
    <div>
      <div className="mb-8">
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
        <h1 className="mt-1 text-3xl font-bold text-white">Integrations</h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          Platform connection inventory and per-event enablement. Static
          app-level API keys (Resend, Beehiiv, Stripe, Monday) never leave
          deployment env. ESP binding is managed under{" "}
          <Link
            href="/organizer/admin/esp"
            className="text-blue-400 hover:text-blue-300"
          >
            Site Admin → ESP
          </Link>
          . Slack/Discord destination channels remain per-event overrides —
          status is listed below without exposing webhook credentials.
        </p>
      </div>

      <aside className="mb-8 rounded-xl border border-blue-500/30 bg-blue-500/10 p-4 text-sm leading-6 text-blue-100">
        <p className="font-medium text-blue-50">What lives where</p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-blue-100/90">
          <li>
            <strong className="font-medium text-white">Deployment env</strong> —
            API keys and tokens (Resend, Beehiiv, Stripe, Monday, ads OAuth app
            secrets, etc.).
          </li>
          <li>
            <strong className="font-medium text-white">
              Site Admin → ESP
            </strong>{" "}
            — deployment-wide ESP provider / list ID / enablement and the
            optional sealed webinar API key (`SiteIntegrationSettings`).
          </li>
          <li>
            <strong className="font-medium text-white">
              Slack / Discord (per event)
            </strong>{" "}
            — destination channel is a deliberate per-event override. Webhook
            URLs are encrypted at rest (#502). Mutations require{" "}
            <code>requireAdmin()</code>. This hub shows status only — never the
            URL.
          </li>
          <li>
            <strong className="font-medium text-white">
              Per-event inventory
            </strong>{" "}
            — enable/disable and non-secret config via the event link below.
          </li>
        </ul>
      </aside>

      <section
        aria-labelledby="admin-integrations-channels-heading"
        className="mb-10"
      >
        <h2
          id="admin-integrations-channels-heading"
          className="mb-3 text-sm font-semibold uppercase tracking-wide text-gray-400"
        >
          Slack &amp; Discord connection status
        </h2>
        <p className="mb-4 text-sm text-gray-500">
          Read-only. Webhook URLs are never rendered here. Open an event&apos;s
          Settings → Slack/Discord to configure the channel.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-gray-700 bg-gray-800/50 p-4">
            <h3 className="font-semibold text-white">Slack</h3>
            <p className="mt-1 text-xs text-gray-500">
              {slackConnected.length} of {events.length} events have a saved
              webhook
            </p>
            {slackConnected.length === 0 ? (
              <p className="mt-3 text-sm text-gray-500">No Slack connections.</p>
            ) : (
              <ul className="mt-3 divide-y divide-gray-800">
                {slackConnected.map((event) => (
                  <li
                    key={`slack-${event.id}`}
                    className="flex items-center justify-between gap-2 py-2 text-sm"
                  >
                    <Link
                      href={`/organizer/events/${event.slug}/settings?tab=slack`}
                      className="truncate text-blue-400 hover:text-blue-300"
                    >
                      {event.name}
                    </Link>
                    <span
                      className={
                        event.slackIntegration?.enabled
                          ? "shrink-0 rounded-full border border-green-500/30 bg-green-500/10 px-2 py-0.5 text-xs text-green-300"
                          : "shrink-0 rounded-full border border-gray-600 bg-gray-900/50 px-2 py-0.5 text-xs text-gray-400"
                      }
                    >
                      {event.slackIntegration?.enabled
                        ? "Enabled"
                        : "Paused"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="rounded-xl border border-gray-700 bg-gray-800/50 p-4">
            <h3 className="font-semibold text-white">Discord</h3>
            <p className="mt-1 text-xs text-gray-500">
              {discordConnected.length} of {events.length} events have a saved
              webhook
            </p>
            {discordConnected.length === 0 ? (
              <p className="mt-3 text-sm text-gray-500">
                No Discord connections.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-gray-800">
                {discordConnected.map((event) => (
                  <li
                    key={`discord-${event.id}`}
                    className="flex items-center justify-between gap-2 py-2 text-sm"
                  >
                    <Link
                      href={`/organizer/events/${event.slug}/settings?tab=discord`}
                      className="truncate text-blue-400 hover:text-blue-300"
                    >
                      {event.name}
                    </Link>
                    <span
                      className={
                        event.discordIntegration?.enabled
                          ? "shrink-0 rounded-full border border-green-500/30 bg-green-500/10 px-2 py-0.5 text-xs text-green-300"
                          : "shrink-0 rounded-full border border-gray-600 bg-gray-900/50 px-2 py-0.5 text-xs text-gray-400"
                      }
                    >
                      {event.discordIntegration?.enabled
                        ? "Enabled"
                        : "Paused"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>

      <section aria-labelledby="admin-integrations-events-heading">
        <h2
          id="admin-integrations-events-heading"
          className="mb-3 text-sm font-semibold uppercase tracking-wide text-gray-400"
        >
          Events
        </h2>
        {events.length === 0 ? (
          <p className="rounded-lg border border-dashed border-gray-700 bg-gray-900/40 p-6 text-sm text-gray-400">
            No events yet.{" "}
            <Link
              href="/organizer/events/new"
              className="text-blue-400 hover:underline"
            >
              Create an event
            </Link>{" "}
            to configure integrations.
          </p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {events.map((event) => (
              <li key={event.id}>
                <Link
                  href={`/organizer/events/${event.slug}/integrations`}
                  className="flex gap-4 rounded-lg border border-gray-700 bg-gray-800 p-5 transition-colors hover:border-blue-600/50 hover:bg-gray-800/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                >
                  <Plug
                    className="h-6 w-6 shrink-0 text-blue-400"
                    aria-hidden={true}
                  />
                  <div className="min-w-0">
                    <h3 className="truncate font-semibold text-white">
                      {event.name}
                    </h3>
                    <p className="mt-1 text-sm text-gray-400">
                      Open integrations inventory
                      {event.status ? ` · ${event.status}` : ""}
                    </p>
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
