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
import {
  buildIntegrationCatalog,
  INTEGRATION_CATEGORIES,
  type IntegrationCapabilityDto,
  type IntegrationCardDto,
  type IntegrationStatus,
} from "@/lib/integrations/catalog";

interface IntegrationsPageProps {
  params: Promise<{ slug: string }>;
}

const STATUS_STYLES: Record<IntegrationStatus, string> = {
  connected: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  error: "border-amber-500/40 bg-amber-500/10 text-amber-200",
  not_configured: "border-gray-600 bg-gray-800 text-gray-300",
};

function CapabilityValue({
  capability,
}: {
  capability: IntegrationCapabilityDto;
}) {
  if (capability.mode === "in_app" && capability.href) {
    return (
      <Link
        href={capability.href}
        className="font-medium text-blue-300 underline-offset-4 hover:text-blue-200 hover:underline"
      >
        {capability.label}
      </Link>
    );
  }

  return <span className="text-gray-400">{capability.label}</span>;
}

function IntegrationCard({ integration }: { integration: IntegrationCardDto }) {
  const capabilities = [
    ["Configure", integration.capabilities.configure],
    ["Test", integration.capabilities.test],
    ["Toggle", integration.capabilities.toggle],
  ] as const;

  return (
    <article className="rounded-xl border border-gray-700 bg-gray-900 p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-white">
            {integration.name}
          </h3>
          <p className="mt-1 text-sm leading-6 text-gray-400">
            {integration.description}
          </p>
        </div>
        <span
          className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${STATUS_STYLES[integration.status]}`}
          aria-label={`${integration.name} status: ${integration.statusLabel}`}
        >
          {integration.statusLabel}
        </span>
      </div>

      <p className="mt-4 text-sm leading-6 text-gray-300">
        {integration.statusDetail}
      </p>

      {integration.enabledForEvent !== null && (
        <p className="mt-3 text-xs font-medium uppercase tracking-wide text-gray-400">
          Event state: {integration.enabledForEvent ? "Enabled" : "Disabled"}
        </p>
      )}

      {integration.requiredEnv.length > 0 && (
        <div className="mt-4 rounded-lg bg-gray-950/70 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">
            Deployment variables
          </p>
          <ul className="mt-2 space-y-1 text-xs text-gray-300">
            {integration.requiredEnv.map((name) => (
              <li key={name}>
                <code>{name}</code>
                {integration.missingEnv.includes(name) ? (
                  <span className="ml-2 text-amber-300">needed</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}

      <dl className="mt-4 divide-y divide-gray-800 border-t border-gray-800 text-sm">
        {capabilities.map(([label, capability]) => (
          <div
            key={label}
            className="flex items-center justify-between gap-4 py-2.5"
          >
            <dt className="text-gray-400">{label}</dt>
            <dd className="text-right">
              <CapabilityValue capability={capability} />
            </dd>
          </div>
        ))}
      </dl>
    </article>
  );
}

export default async function IntegrationsPage({
  params,
}: IntegrationsPageProps) {
  const { slug } = await params;
  await requireAdmin();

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

      <div className="mt-8 space-y-10">
        {INTEGRATION_CATEGORIES.map((category) => {
          const entries = integrations.filter(
            (integration) => integration.category === category,
          );
          if (entries.length === 0) return null;

          return (
            <section
              key={category}
              aria-labelledby={`category-${category.replaceAll(/[^a-z]+/gi, "-").toLowerCase()}`}
            >
              <h2
                id={`category-${category.replaceAll(/[^a-z]+/gi, "-").toLowerCase()}`}
                className="text-xl font-semibold text-white"
              >
                {category}
              </h2>
              <div className="mt-4 grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
                {entries.map((integration) => (
                  <IntegrationCard
                    key={integration.id}
                    integration={integration}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
