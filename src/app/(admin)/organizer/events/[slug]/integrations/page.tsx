/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export const dynamic = "force-dynamic";

import { notFound } from "next/navigation";
import { requireAdminOrDemoEvent } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { buildIntegrationCatalog } from "@/lib/integrations/catalog";
import IntegrationsInventory from "./integrations-inventory";

interface IntegrationsPageProps {
  params: Promise<{ slug: string }>;
}

export default async function IntegrationsPage({
  params,
}: IntegrationsPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: {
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
    },
  });

  if (!event) notFound();

  const integrations = buildIntegrationCatalog({
    eventSlug: event.slug,
    event: {
      espEnabled: event.espEnabled,
      espProvider: event.espProvider,
      espListId: event.espListId,
      agentEnabled: event.agentEnabled,
      slackConfigured: event.slackIntegration !== null,
      slackEnabled: event.slackIntegration?.enabled === true,
    },
  });

  return (
    <div className="mx-auto w-full max-w-7xl">
      <header>
        <p className="text-sm font-semibold uppercase tracking-wide text-blue-300">
          Platform admin · {event.name}
        </p>
        <h1 className="mt-2 text-3xl font-bold text-white">Integrations</h1>
        <p className="mt-3 max-w-3xl text-gray-400">
          See which shipped services are configured and open their existing
          event controls. Connected means required configuration was detected;
          it does not claim a live provider test succeeded.
        </p>
      </header>

      <aside className="mt-6 rounded-xl border border-blue-500/30 bg-blue-500/10 p-4 text-sm leading-6 text-blue-100">
        This read-only inventory is limited to platform administrators.
        Event-role access remains unavailable until scoped authorization is
        implemented. Credentials stay in deployment or provider settings; this
        page displays variable names and redacted state only, never secret
        values, and never contacts providers while rendering.
      </aside>

      <IntegrationsInventory integrations={integrations}/>
    </div>
  );
}
