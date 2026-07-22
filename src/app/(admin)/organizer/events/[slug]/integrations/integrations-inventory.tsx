"use client";

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  DEFAULT_OPEN_INTEGRATION_CATEGORIES,
  INTEGRATION_CATEGORIES,
  INTEGRATION_DISPLAY_PRIORITY,
  type IntegrationCapabilityDto,
  type IntegrationCardDto,
  type IntegrationCategory,
  type IntegrationStatus,
} from "@/lib/integrations/catalog-shared";

const STATUS_STYLES: Record<IntegrationStatus, string> = {
  connected: "border-emerald-500/50 bg-emerald-500/15 text-emerald-200",
  error: "border-amber-500/50 bg-amber-500/15 text-amber-100",
  not_configured: "border-gray-600 bg-gray-800/90 text-gray-300",
};

const STATUS_DOT: Record<IntegrationStatus, string> = {
  connected: "bg-emerald-400",
  error: "bg-amber-400",
  not_configured: "bg-gray-500",
};

type CategoryFilter = "all" | IntegrationCategory;

function categoryDomId(category: string): string {
  return `category-${category.replaceAll(/[^a-z]+/gi, "-").toLowerCase()}`;
}

function sortByDisplayPriority(a: IntegrationCardDto, b: IntegrationCardDto) {
  const aRank = INTEGRATION_DISPLAY_PRIORITY[a.id] ?? 1000;
  const bRank = INTEGRATION_DISPLAY_PRIORITY[b.id] ?? 1000;
  if (aRank !== bRank) return aRank - bRank;
  return a.name.localeCompare(b.name);
}

function matchesQuery(integration: IntegrationCardDto, query: string): boolean {
  if (!query) return true;
  const haystack = [
    integration.name,
    integration.description,
    integration.category,
    integration.statusLabel,
    ...integration.requiredEnv,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(query);
}

function CapabilityValue({
  capability,
}: {
  capability: IntegrationCapabilityDto;
}) {
  if (capability.mode === "in_app" && capability.href) {
    return (
      <Link
        href={capability.href}
        className="rounded-md border border-blue-500/40 bg-blue-500/10 px-2 py-1 text-xs font-medium text-blue-200 transition-colors hover:border-blue-400/60 hover:bg-blue-500/20 hover:text-blue-100"
      >
        {capability.label}
      </Link>
    );
  }

  return (
    <span className="rounded-md border border-gray-700 bg-gray-950/50 px-2 py-1 text-xs text-gray-500">
      {capability.label}
    </span>
  );
}

function StatusPill({
  name,
  status,
  statusLabel,
}: {
  name: string;
  status: IntegrationStatus;
  statusLabel: string;
}) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold tracking-wide ${STATUS_STYLES[status]}`}
      aria-label={`${name} status: ${statusLabel}`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${STATUS_DOT[status]}`}
        aria-hidden
      />
      {statusLabel}
    </span>
  );
}

function IntegrationCard({ integration }: { integration: IntegrationCardDto }) {
  const capabilities = [
    ["Configure", integration.capabilities.configure],
    ["Test", integration.capabilities.test],
    ["Toggle", integration.capabilities.toggle],
  ] as const;

  const missingCount = integration.missingEnv.length;
  const envCount = integration.requiredEnv.length;

  return (
    <article className="flex flex-col rounded-xl border border-gray-700/90 bg-gray-900 p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-base font-semibold text-white">
            {integration.name}
          </h3>
          <p className="mt-1 line-clamp-2 text-sm leading-5 text-gray-400">
            {integration.description}
          </p>
        </div>
        <StatusPill
          name={integration.name}
          status={integration.status}
          statusLabel={integration.statusLabel}
        />
      </div>

      <p
        className="mt-2 line-clamp-2 text-xs leading-5 text-gray-500"
        title={integration.statusDetail}
      >
        {integration.statusDetail}
      </p>

      {integration.enabledForEvent !== null && (
        <p className="mt-2 text-[11px] font-medium uppercase tracking-wide text-gray-500">
          Event:{" "}
          <span
            className={
              integration.enabledForEvent ? "text-emerald-300" : "text-gray-400"
            }
          >
            {integration.enabledForEvent ? "Enabled" : "Disabled"}
          </span>
        </p>
      )}

      {envCount > 0 && (
        <details className="group mt-3 rounded-lg border border-gray-800 bg-gray-950/60">
          <summary className="cursor-pointer list-none px-3 py-2 text-xs font-medium text-gray-400 marker:content-none [&::-webkit-details-marker]:hidden">
            <span className="inline-flex items-center gap-2">
              <span
                className="text-gray-600 transition-transform group-open:rotate-90"
                aria-hidden
              >
                ▸
              </span>
              Deployment variables
              <span className="rounded-full bg-gray-800 px-1.5 py-0.5 text-[10px] tabular-nums text-gray-400">
                {envCount}
              </span>
              {missingCount > 0 ? (
                <span className="text-amber-300">
                  {missingCount} needed
                </span>
              ) : null}
            </span>
          </summary>
          <ul className="space-y-1 border-t border-gray-800 px-3 py-2 text-xs text-gray-300">
            {integration.requiredEnv.map((name) => (
              <li key={name} className="flex flex-wrap items-center gap-2">
                <code className="rounded bg-gray-900 px-1 py-0.5">{name}</code>
                {integration.missingEnv.includes(name) ? (
                  <span className="text-amber-300">needed</span>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      )}

      <dl className="mt-auto flex flex-wrap gap-2 border-t border-gray-800 pt-3">
        {capabilities.map(([label, capability]) => (
          <div key={label} className="flex flex-col gap-1">
            <dt className="sr-only">{label}</dt>
            <dd>
              <CapabilityValue capability={capability} />
            </dd>
          </div>
        ))}
      </dl>
    </article>
  );
}

function defaultOpenSet(integrations: IntegrationCardDto[]): Set<string> {
  const open = new Set<string>(DEFAULT_OPEN_INTEGRATION_CATEGORIES);
  for (const integration of integrations) {
    if (integration.status === "error") {
      open.add(integration.category);
    }
  }
  return open;
}

export default function IntegrationsInventory({
  integrations,
}: {
  integrations: IntegrationCardDto[];
}) {
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [openCategories, setOpenCategories] = useState<Set<string>>(() =>
    defaultOpenSet(integrations),
  );

  const normalizedQuery = query.trim().toLowerCase();

  const filtered = useMemo(() => {
    return integrations
      .filter((integration) => {
        if (
          categoryFilter !== "all" &&
          integration.category !== categoryFilter
        ) {
          return false;
        }
        return matchesQuery(integration, normalizedQuery);
      })
      .slice()
      .sort(sortByDisplayPriority);
  }, [integrations, categoryFilter, normalizedQuery]);

  const sections = useMemo(() => {
    return INTEGRATION_CATEGORIES.map((category) => {
      const entries = filtered
        .filter((integration) => integration.category === category)
        .sort(sortByDisplayPriority);
      return { category, entries };
    }).filter((section) => section.entries.length > 0);
  }, [filtered]);

  const totalVisible = filtered.length;

  function toggleCategory(category: string) {
    setOpenCategories((prev) => {
      const next = new Set(prev);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  }

  function isSectionOpen(category: string): boolean {
    // Single-category tab or a sole matching section: show content without a click.
    if (categoryFilter !== "all") return true;
    if (sections.length === 1) return true;
    return openCategories.has(category);
  }

  return (
    <div className="mt-8 space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div
          role="tablist"
          aria-label="Integration categories"
          className="flex flex-wrap gap-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={categoryFilter === "all"}
            onClick={() => setCategoryFilter("all")}
            className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
              categoryFilter === "all"
                ? "border-blue-400/60 bg-blue-500/20 text-blue-100"
                : "border-gray-700 bg-gray-900 text-gray-400 hover:border-gray-600 hover:text-gray-200"
            }`}
          >
            All
          </button>
          {INTEGRATION_CATEGORIES.map((category) => {
            const count = integrations.filter(
              (item) => item.category === category,
            ).length;
            if (count === 0) return null;
            return (
              <button
                key={category}
                type="button"
                role="tab"
                aria-selected={categoryFilter === category}
                onClick={() => setCategoryFilter(category)}
                className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  categoryFilter === category
                    ? "border-blue-400/60 bg-blue-500/20 text-blue-100"
                    : "border-gray-700 bg-gray-900 text-gray-400 hover:border-gray-600 hover:text-gray-200"
                }`}
              >
                {category}
              </button>
            );
          })}
        </div>

        <label className="block w-full max-w-sm">
          <span className="sr-only">Search integrations</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter by name, status, or variable…"
            className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-white placeholder:text-gray-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </label>
      </div>

      <p className="text-xs text-gray-500" aria-live="polite">
        Showing {totalVisible} of {integrations.length} integrations
        {categoryFilter !== "all" ? ` · ${categoryFilter}` : ""}
        {normalizedQuery ? ` · “${query.trim()}”` : ""}
      </p>

      {sections.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-700 bg-gray-900/40 px-4 py-10 text-center text-sm text-gray-400">
          No integrations match this filter.
        </div>
      ) : (
        <div className="space-y-4">
          {sections.map(({ category, entries }) => {
            const open = isSectionOpen(category);
            const errorCount = entries.filter(
              (item) => item.status === "error",
            ).length;
            const connectedCount = entries.filter(
              (item) => item.status === "connected",
            ).length;
            const sectionId = categoryDomId(category);

            return (
              <section
                key={category}
                aria-labelledby={sectionId}
                className="overflow-hidden rounded-xl border border-gray-800 bg-gray-950/40"
              >
                <h2 id={sectionId} className="sr-only">
                  {category}
                </h2>
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-gray-900/60"
                  aria-expanded={open}
                  aria-controls={`${sectionId}-panel`}
                  onClick={() => {
                    if (categoryFilter === "all") toggleCategory(category);
                  }}
                  disabled={categoryFilter !== "all"}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {categoryFilter === "all" && (
                      <span
                        className={`text-gray-500 transition-transform ${open ? "rotate-90" : ""}`}
                        aria-hidden
                      >
                        ▸
                      </span>
                    )}
                    <span className="text-base font-semibold text-white">
                      {category}
                    </span>
                    <span className="rounded-full bg-gray-800 px-2 py-0.5 text-[11px] tabular-nums text-gray-400">
                      {entries.length}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-wrap items-center gap-2 text-[11px] text-gray-500">
                    {connectedCount > 0 && (
                      <span className="text-emerald-400/90">
                        {connectedCount} connected
                      </span>
                    )}
                    {errorCount > 0 && (
                      <span className="text-amber-300">
                        {errorCount} need attention
                      </span>
                    )}
                  </span>
                </button>

                {open && (
                  <div
                    id={`${sectionId}-panel`}
                    className="border-t border-gray-800 px-4 py-4"
                  >
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                      {entries.map((integration) => (
                        <IntegrationCard
                          key={integration.id}
                          integration={integration}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
