"use client";

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from "next/link";
import {
  useId,
  useMemo,
  useState,
  useTransition,
  type FormEvent,
} from "react";
import {
  DEFAULT_OPEN_INTEGRATION_CATEGORIES,
  INTEGRATION_CATEGORIES,
  type IntegrationCapabilityDto,
  type IntegrationCardDto,
  type IntegrationStatus,
} from "@/lib/integrations/catalog-shared";
import {
  getConfigFieldsForIntegration,
  getIntegrationEnvStatusMessage,
  type IntegrationConfigField,
} from "@/lib/integrations/config-fields";
import {
  buildIntegrationSections,
  filterIntegrations,
  type IntegrationCategoryFilter,
} from "@/lib/integrations/inventory-grouping";
import {
  saveEventIntegrationConfigAction,
  setEventIntegrationEnabledAction,
} from "./actions";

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

const inputClass =
  "mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white placeholder:text-gray-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500";
const labelClass = "block text-xs font-medium text-gray-300";

function categoryDomId(category: string): string {
  return `category-${category.replaceAll(/[^a-z]+/gi, "-").toLowerCase()}`;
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

function EnabledToggle({
  integrationId,
  name,
  enabled,
  pending,
  onToggle,
}: {
  integrationId: string;
  name: string;
  enabled: boolean;
  pending: boolean;
  onToggle: (next: boolean) => void;
}) {
  const switchId = useId();
  return (
    <div className="flex items-center gap-2">
      <span
        className={`text-[11px] font-semibold uppercase tracking-wide ${
          enabled ? "text-emerald-300" : "text-gray-500"
        }`}
      >
        {enabled ? "On" : "Off"}
      </span>
      <button
        id={switchId}
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label={`${name} event integration ${enabled ? "enabled" : "disabled"}`}
        disabled={pending}
        data-integration-id={integrationId}
        onClick={() => onToggle(!enabled)}
        className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900 disabled:cursor-wait disabled:opacity-60 ${
          enabled
            ? "border-emerald-400/70 bg-emerald-500"
            : "border-gray-600 bg-gray-700"
        }`}
      >
        <span
          aria-hidden
          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
            enabled ? "translate-x-6" : "translate-x-1"
          }`}
        />
      </button>
    </div>
  );
}

function ConfigModal({
  integration,
  initialConfig,
  eventSlug,
  onClose,
  onSaved,
}: {
  integration: IntegrationCardDto;
  initialConfig: Record<string, string>;
  eventSlug: string;
  onClose: () => void;
  onSaved: (config: Record<string, string>) => void;
}) {
  const titleId = useId();
  const fields = getConfigFieldsForIntegration(integration.id);
  const [values, setValues] = useState<Record<string, string>>(() => {
    const next: Record<string, string> = {};
    for (const field of fields) {
      next[field.key] = initialConfig[field.key] ?? "";
    }
    return next;
  });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const envStatus = getIntegrationEnvStatusMessage(
    integration.id,
    integration.requiredEnv,
  );

  function setField(key: string, value: string) {
    setValues((prev) => ({ ...prev, [key]: value }));
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      // Only send allowlisted field keys from the registry — never invent secret inputs.
      const payload: Record<string, string> = {};
      for (const field of fields) {
        payload[field.key] = values[field.key] ?? "";
      }
      const result = await saveEventIntegrationConfigAction(
        eventSlug,
        integration.id,
        payload,
      );
      if (!result.success) {
        setError(result.error ?? "Failed to save configuration");
        return;
      }
      onSaved(result.config ?? payload);
      onClose();
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-t-xl border border-gray-700 bg-gray-900 shadow-xl sm:rounded-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-gray-800 p-4 sm:p-5">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-semibold text-white">
              Configure {integration.name}
            </h2>
            <p className="mt-1 text-xs text-gray-500">
              Non-secret event settings only. Secrets stay in the environment.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-gray-400 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            aria-label="Close configuration"
          >
            <span aria-hidden className="text-xl leading-none">
              ×
            </span>
          </button>
        </div>

        <form className="space-y-4 p-4 sm:p-5" onSubmit={handleSubmit}>
          <div className="rounded-lg border border-gray-800 bg-gray-950/70 px-3 py-2.5 text-xs leading-5 text-gray-400">
            <p className="font-medium text-gray-300">Environment credentials</p>
            <p className="mt-1">{envStatus}</p>
          </div>

          {fields.map((field) => (
            <ConfigFieldInput
              key={field.key}
              field={field}
              integrationId={integration.id}
              value={values[field.key] ?? ""}
              onChange={(value) => setField(field.key, value)}
            />
          ))}

          {error ? (
            <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
              {error}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-gray-800 pt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={pending}
              className="rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm font-medium text-gray-300 hover:border-gray-600 hover:text-white disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={pending}
              className="rounded-lg border border-blue-500/50 bg-blue-500/20 px-3 py-2 text-sm font-semibold text-blue-100 hover:bg-blue-500/30 disabled:opacity-50"
            >
              {pending ? "Saving…" : "Save configuration"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function ConfigFieldInput({
  field,
  integrationId,
  value,
  onChange,
}: {
  field: IntegrationConfigField;
  integrationId: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const fieldId = `${integrationId}-${field.key}`;
  return (
    <div>
      <label htmlFor={fieldId} className={labelClass}>
        {field.label}
      </label>
      <input
        id={fieldId}
        name={field.key}
        type={field.type ?? "text"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={field.placeholder}
        autoComplete={field.autoComplete ?? "off"}
        className={inputClass}
      />
      {field.helpText ? (
        <p className="mt-1 text-xs text-gray-500">{field.helpText}</p>
      ) : null}
    </div>
  );
}

function IntegrationCard({
  integration,
  eventSlug,
  enabled,
  config,
  onEnabledChange,
  onConfigChange,
}: {
  integration: IntegrationCardDto;
  eventSlug: string;
  enabled: boolean;
  config: Record<string, string>;
  onEnabledChange: (integrationId: string, enabled: boolean) => void;
  onConfigChange: (
    integrationId: string,
    config: Record<string, string>,
  ) => void;
}) {
  const [configOpen, setConfigOpen] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [togglePending, startToggle] = useTransition();

  const secondaryCapabilities = [
    ["Test", integration.capabilities.test],
  ] as const;

  // Keep useful deep links (ESP / Slack settings) as secondary when present.
  const deepLink =
    integration.capabilities.configure.mode === "in_app" &&
    integration.capabilities.configure.href
      ? integration.capabilities.configure
      : null;

  const missingCount = integration.missingEnv.length;
  const envCount = integration.requiredEnv.length;

  function handleToggle(next: boolean) {
    setToggleError(null);
    // Optimistic UI; roll back on failure.
    onEnabledChange(integration.id, next);
    startToggle(async () => {
      const result = await setEventIntegrationEnabledAction(
        eventSlug,
        integration.id,
        next,
      );
      if (!result.success) {
        onEnabledChange(integration.id, !next);
        setToggleError(result.error ?? "Failed to update");
      }
    });
  }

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
        <div className="flex shrink-0 flex-col items-end gap-2">
          <StatusPill
            name={integration.name}
            status={integration.status}
            statusLabel={integration.statusLabel}
          />
          <EnabledToggle
            integrationId={integration.id}
            name={integration.name}
            enabled={enabled}
            pending={togglePending}
            onToggle={handleToggle}
          />
        </div>
      </div>

      {/* Verbose status copy + env vars live under Details (progressive disclosure). */}
      {envCount === 0 && integration.statusDetail ? (
        <p
          className="mt-2 line-clamp-2 text-xs leading-5 text-gray-500"
          title={integration.statusDetail}
        >
          {integration.statusDetail}
        </p>
      ) : null}

      {integration.enabledForEvent !== null && (
        <p className="mt-2 text-[11px] font-medium uppercase tracking-wide text-gray-500">
          Provider event flag:{" "}
          <span
            className={
              integration.enabledForEvent ? "text-emerald-300" : "text-gray-400"
            }
          >
            {integration.enabledForEvent ? "Enabled" : "Disabled"}
          </span>
        </p>
      )}

      {toggleError ? (
        <p className="mt-2 text-xs text-red-300" role="alert">
          {toggleError}
        </p>
      ) : null}

      {envCount > 0 && (
        <details className="group mt-3 rounded-lg border border-gray-800 bg-gray-950/60">
          <summary
            className="cursor-pointer list-none px-3 py-2 text-xs font-medium text-gray-400 marker:content-none focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70 focus-visible:ring-inset [&::-webkit-details-marker]:hidden"
            aria-label={`${integration.name} details: ${envCount} deployment variables${missingCount > 0 ? `, ${missingCount} needed` : ""}`}
          >
            <span className="inline-flex flex-wrap items-center gap-2">
              <span
                className="text-gray-600 transition-transform group-open:rotate-90"
                aria-hidden
              >
                ▸
              </span>
              <span>Details</span>
              <span className="text-gray-600" aria-hidden>
                ·
              </span>
              <span>Deployment variables</span>
              <span className="rounded-full bg-gray-800 px-1.5 py-0.5 text-[10px] tabular-nums text-gray-400">
                {envCount}
              </span>
              {missingCount > 0 ? (
                <span className="text-amber-300">{missingCount} needed</span>
              ) : null}
            </span>
          </summary>
          <div className="border-t border-gray-800 px-3 py-2">
            <p className="mb-2 text-[11px] leading-4 text-gray-500">
              {integration.statusDetail}
            </p>
            <ul className="space-y-1 text-xs text-gray-300">
              {integration.requiredEnv.map((name) => (
                <li key={name} className="flex flex-wrap items-center gap-2">
                  <code className="rounded bg-gray-900 px-1 py-0.5">{name}</code>
                  {integration.missingEnv.includes(name) ? (
                    <span className="text-amber-300">needed</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        </details>
      )}

      <dl className="mt-auto flex flex-wrap gap-2 border-t border-gray-800 pt-3">
        <div className="flex flex-col gap-1">
          <dt className="sr-only">Configure</dt>
          <dd>
            <button
              type="button"
              onClick={() => setConfigOpen(true)}
              className="rounded-md border border-blue-500/40 bg-blue-500/10 px-2 py-1 text-xs font-medium text-blue-200 transition-colors hover:border-blue-400/60 hover:bg-blue-500/20 hover:text-blue-100"
            >
              Configure
            </button>
          </dd>
        </div>
        {deepLink ? (
          <div className="flex flex-col gap-1">
            <dt className="sr-only">Open settings</dt>
            <dd>
              <CapabilityValue capability={deepLink} />
            </dd>
          </div>
        ) : null}
        {secondaryCapabilities.map(([label, capability]) => (
          <div key={label} className="flex flex-col gap-1">
            <dt className="sr-only">{label}</dt>
            <dd>
              <CapabilityValue capability={capability} />
            </dd>
          </div>
        ))}
      </dl>

      {configOpen ? (
        <ConfigModal
          integration={integration}
          initialConfig={config}
          eventSlug={eventSlug}
          onClose={() => setConfigOpen(false)}
          onSaved={(next) => onConfigChange(integration.id, next)}
        />
      ) : null}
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
  eventSlug,
  integrations,
  enabledMap = {},
  configMap = {},
}: {
  eventSlug: string;
  integrations: IntegrationCardDto[];
  enabledMap?: Record<string, boolean>;
  configMap?: Record<string, Record<string, string>>;
}) {
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] =
    useState<IntegrationCategoryFilter>("all");
  const [openCategories, setOpenCategories] = useState<Set<string>>(() =>
    defaultOpenSet(integrations),
  );
  const [localEnabled, setLocalEnabled] = useState<Record<string, boolean>>(
    () => ({ ...enabledMap }),
  );
  const [localConfig, setLocalConfig] = useState<
    Record<string, Record<string, string>>
  >(() => ({ ...configMap }));

  const normalizedQuery = query.trim().toLowerCase();

  const filtered = useMemo(
    () =>
      filterIntegrations(integrations, {
        categoryFilter,
        query: normalizedQuery,
      }),
    [integrations, categoryFilter, normalizedQuery],
  );

  const sections = useMemo(
    () =>
      buildIntegrationSections(integrations, {
        categoryFilter,
        query: normalizedQuery,
      }),
    [integrations, categoryFilter, normalizedQuery],
  );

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

  function handleEnabledChange(integrationId: string, enabled: boolean) {
    setLocalEnabled((prev) => ({ ...prev, [integrationId]: enabled }));
  }

  function handleConfigChange(
    integrationId: string,
    config: Record<string, string>,
  ) {
    setLocalConfig((prev) => ({ ...prev, [integrationId]: config }));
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
                  className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-gray-900/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70 focus-visible:ring-inset disabled:cursor-default"
                  aria-expanded={open}
                  aria-controls={`${sectionId}-panel`}
                  aria-label={`${category}, ${entries.length} integration${entries.length === 1 ? "" : "s"}${open ? ", expanded" : ", collapsed"}`}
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
                          eventSlug={eventSlug}
                          enabled={localEnabled[integration.id] === true}
                          config={localConfig[integration.id] ?? {}}
                          onEnabledChange={handleEnabledChange}
                          onConfigChange={handleConfigChange}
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
