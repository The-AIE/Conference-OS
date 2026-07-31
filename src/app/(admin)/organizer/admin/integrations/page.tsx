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
 * Deployment credentials (API keys, tokens) stay in env — #658 confirmed
 * this is already true for every provider except the Slack/Discord webhook
 * URL, which is a per-event credential by design (see below). Per-event
 * enablement and non-secret config live on EventIntegration /
 * SlackIntegration / DiscordIntegration — open an event below to manage
 * that inventory.
 *
 * Design decision (#658): the Slack/Discord destination channel (and the
 * ESP list/publication id on the companion ESP hub) are a deliberate,
 * documented per-event override, not an oversight — different events may
 * legitimately want different channels or lists. Both remain configured per
 * event, but ONLY a site admin can reach that page or call its Server
 * Actions (`requireAdmin()` gates the page and every mutation in
 * `settings/actions.ts` — an organizer without the admin role cannot see or
 * edit these forms, even from the event's own Settings/ESP pages).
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
    },
  });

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
          Platform connection inventory and per-event enablement. Provider API
          keys/tokens (Resend, Beehiiv, Stripe, Luma, Monday, ads OAuth app
          secrets, etc.) never leave deployment env; this panel only shows
          connection state and non-secret configuration. The one exception —
          the Slack/Discord webhook URL is a per-event credential stored in
          the database by design, not an env var — is called out below. Event
          organizers no longer see Integrations under Operations.
        </p>
      </div>

      <aside className="mb-8 rounded-xl border border-blue-500/30 bg-blue-500/10 p-4 text-sm leading-6 text-blue-100">
        <p className="font-medium text-blue-50">What lives where</p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-blue-100/90">
          <li>
            <strong className="font-medium text-white">Deployment env</strong> —
            API keys and tokens (Resend, Beehiiv, Stripe, Luma, Monday, ads
            OAuth app secrets, etc.).
          </li>
          <li>
            <strong className="font-medium text-white">Per-event inventory</strong>{" "}
            — enable/disable and non-secret ids (list ids, board ids, Luma event
            id) via the event link below.
          </li>
          <li>
            <strong className="font-medium text-white">
              Event Settings (edit: admin-only)
            </strong>{" "}
            — the Slack/Discord destination channel and related notification
            toggles remain configured per event (a deliberate override, since
            events may want different channels). The webhook URL is a real,
            per-event credential stored in the database, not an env var —
            saving or changing it always requires the site-admin role
            (Server Actions call <code>requireAdmin()</code>). The page
            itself can also render read-only for an active demo-preview
            session (redacted values, no working save/test buttons), the
            same demo pattern used across this app&apos;s Settings page —
            it is not reachable by a plain event organizer either way.
          </li>
        </ul>
      </aside>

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
