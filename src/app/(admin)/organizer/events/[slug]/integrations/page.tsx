/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export const dynamic = "force-dynamic";

import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { buildIntegrationCatalog } from "@/lib/integrations/catalog";
import {
  buildKeyedMap,
  parseStoredIntegrationConfig,
} from "@/lib/integrations/config-fields";
import { resolveEspBinding } from "@/lib/site-integration-settings";
import IntegrationsInventory from "./integrations-inventory";

interface IntegrationsPageProps {
  params: Promise<{ slug: string }>;
}

/**
 * Per-event integrations inventory (#730). Platform admin only — not in the
 * organizer Operations sidebar. Entry point: Site Admin → Integrations.
 * Per-event Slack/Discord/ESP settings stay under Settings / ESP; this page
 * is the admin inventory + non-secret config toggles for the event.
 */
export default async function IntegrationsPage({
  params,
}: IntegrationsPageProps) {
  const { slug } = await params;
  // Fail closed for non-admins (including EventMember organizers and demo
  // preview). Mutations already use requireAdmin in actions.ts.
  await requireAdmin();

  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      slug: true,
      espEnabled: true,
      espProvider: true,
      espListId: true,
      agentEnabled: true,
      slackIntegration: {
        // A saved row is enough to report configured state. Never select or
        // serialize the webhook credential on this render path.
        select: { enabled: true },
      },
      discordIntegration: {
        select: { enabled: true },
      },
      integrations: {
        select: {
          integrationId: true,
          enabled: true,
          config: true,
        },
      },
    },
  });

  if (!event) notFound();

  const espBinding = await resolveEspBinding({
    eventFallback: {
      espEnabled: event.espEnabled,
      espProvider: event.espProvider,
      espListId: event.espListId,
    },
  });

  // `EventIntegration.integrationId` is an unconstrained DB string —
  // `buildKeyedMap()` (not a `{}` literal + bracket-assignment loop) is
  // required here to stay safe against a `"__proto__"`-shaped one; see its
  // own doc comment for the full reasoning (PR #1012, rounds 2-3).
  const enabledMap: Record<string, boolean> = buildKeyedMap(
    event.integrations,
    (row) => row.integrationId,
    (row) => row.enabled,
  );
  const configMap: Record<string, Record<string, string>> = buildKeyedMap(
    event.integrations,
    (row) => row.integrationId,
    (row) => parseStoredIntegrationConfig(row.config, row.integrationId),
  );

  const integrations = buildIntegrationCatalog({
    eventSlug: event.slug,
    event: {
      espEnabled: espBinding.espEnabled,
      espProvider: espBinding.espProvider,
      espListId: espBinding.espListId,
      agentEnabled: event.agentEnabled,
      slackConfigured: event.slackIntegration !== null,
      slackEnabled: event.slackIntegration?.enabled === true,
      discordConfigured: event.discordIntegration !== null,
      discordEnabled: event.discordIntegration?.enabled === true,
    },
  });

  return (
    <div className="mx-auto w-full max-w-7xl">
      <header>
        <p className="text-sm font-semibold uppercase tracking-wide text-blue-300">
          <Link
            href="/organizer/admin/integrations"
            className="hover:text-blue-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            Site administration · Integrations
          </Link>
          {" · "}
          {event.name}
        </p>
        <h1 className="mt-2 text-3xl font-bold text-white">Integrations</h1>
        <p className="mt-3 max-w-3xl text-gray-400">
          Enable services per event and open non-secret configuration. Connected
          means required deployment configuration was detected; it does not claim
          a live provider test succeeded. API keys and tokens stay in the
          environment — never on this form.
        </p>
      </header>

      <aside className="mt-6 rounded-xl border border-blue-500/30 bg-blue-500/10 p-4 text-sm leading-6 text-blue-100">
        Platform administrators only — this surface is not in the event
        Operations nav. Credentials stay in deployment or provider settings;
        this page displays variable names and redacted state only, never secret
        values, and never contacts providers while rendering.
      </aside>

      <IntegrationsInventory
        eventSlug={event.slug}
        integrations={integrations}
        enabledMap={enabledMap}
        configMap={configMap}
      />
    </div>
  );
}
