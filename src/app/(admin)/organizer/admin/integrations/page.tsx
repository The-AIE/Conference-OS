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
 * credentials (Resend/Beehiiv/Stripe/Luma/Monday API keys) live in
 * deployment env only — this hub never touches those. The Slack/Discord
 * webhook URL is the one credential this hub's linked pages DO store in
 * the database (per event, by design) — it is field-level encrypted at
 * rest via `sealField`/`SECRETS_ENCRYPTION_KEY` (`src/lib/field-
 * encryption.ts`), not plaintext. Per-event enablement and non-secret
 * config for the providers this hub covers live on EventIntegration /
 * SlackIntegration / DiscordIntegration — open an event below to manage
 * that inventory.
 *
 * Deliberately NOT claiming anything here about ad-channel OAuth
 * connections (LinkedIn/Meta/Google Ads) — those are a different
 * subsystem (src/lib/promotions/channels), out of #658's scope, and this
 * codebase currently has a real, pre-existing contradiction between the
 * connection.ts files for those 3 channels (each doc comment says "sealed
 * at rest") and docs/runbooks/slack-integration.md's "Residual plaintext
 * integration secrets" section (claims those three remain plaintext,
 * pending #95) — worth its own follow-up, not resolved here.
 *
 * Design decision (#658): the Slack/Discord destination channel (and the
 * ESP list/publication id on the companion ESP hub) are a deliberate,
 * documented per-event override, not an oversight — different events may
 * legitimately want different channels or lists. Access is NOT uniform
 * across every page that touches this data — every mutation (Server Action)
 * always requires `requireAdmin()`, but the page-level VIEW guard differs:
 * the event Settings page (Slack/Discord) uses `requireAdminOrDemoEvent()`
 * (an active demo-preview session may view it read-only, redacted), while
 * the event ESP page uses `requireAdmin()` with no demo-preview exception.
 * Either way, a plain event organizer without the admin role cannot reach
 * or edit any of these forms.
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
          Platform connection inventory and per-event enablement. Static
          app-level API keys (Resend, Beehiiv, Stripe, Luma, Monday, ads
          OAuth app secrets) never leave deployment env; this panel only
          shows connection state and non-secret configuration. The one
          credential this hub&apos;s pages DO store per event — the
          Slack/Discord webhook URL — lives in the database, encrypted at
          rest, not in an env var. See &quot;What lives where&quot; below.
          Event organizers no longer see Integrations under Operations.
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
              Event Settings — Slack/Discord
            </strong>{" "}
            — the destination channel and notification toggles remain
            configured per event (a deliberate override, since events may
            want different channels). The webhook URL is a real,
            encrypted-at-rest credential — saving or changing it always
            requires the site-admin role (every mutation calls{" "}
            <code>requireAdmin()</code>). The page itself uses the broader{" "}
            <code>requireAdminOrDemoEvent()</code>, so an active
            demo-preview session may view it read-only (redacted values, no
            working save/test buttons) — a plain event organizer without
            either the admin role or an active demo session cannot reach it
            at all.
          </li>
          <li>
            <strong className="font-medium text-white">
              Event ESP (companion hub)
            </strong>{" "}
            — the per-event list/publication id follows the same
            deliberate-override design, but the guard is stricter:{" "}
            <code>requireAdmin()</code> only, no demo-preview exception.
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
