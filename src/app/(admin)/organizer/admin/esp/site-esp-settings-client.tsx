/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { EspProvider } from "@prisma/client";
import LoadingSpinner from "@/components/loading-spinner";
import type { BeehiivConnectionStatus } from "@/lib/esp/beehiiv-connection";
import {
  resolveEspDivergenceAction,
  testSiteBeehiivConnectionAction,
  updateSiteEspConfigAction,
} from "./actions";

export type DivergenceGroupDto = {
  fingerprintKey: string;
  espEnabled: boolean;
  espProvider: string | null;
  espListId: string | null;
  hasWebinarApiKey: boolean;
  events: Array<{ id: string; slug: string; name: string }>;
};

export type SiteEspSettingsClientProps = {
  mode: "ready" | "empty" | "divergent";
  initial: {
    espEnabled: boolean;
    espProvider: string | null;
    espListId: string | null;
    webinarApiKeyConfigured: boolean;
    webinarApiKeyLast4: string | null;
  } | null;
  divergenceGroups: DivergenceGroupDto[];
  apiKeyLabel: string;
  apiKeyConfigured: boolean;
  initialConnectionStatus: BeehiivConnectionStatus;
  autoBackfilled: boolean;
};

function statusBadgeClasses(status: BeehiivConnectionStatus): string {
  if (status === "connected") {
    return "bg-green-500/10 text-green-400 border-green-500/20";
  }
  if (status === "error") {
    return "bg-red-500/10 text-red-400 border-red-500/20";
  }
  return "bg-slate-500/10 text-slate-300 border-slate-500/20";
}

function statusLabel(status: BeehiivConnectionStatus): string {
  if (status === "connected") return "Connected";
  if (status === "error") return "Error";
  return "Not configured";
}

export default function SiteEspSettingsClient({
  mode,
  initial,
  divergenceGroups,
  apiKeyLabel,
  apiKeyConfigured,
  initialConnectionStatus,
  autoBackfilled,
}: SiteEspSettingsClientProps) {
  const router = useRouter();
  const formId = useId();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [connectionStatus, setConnectionStatus] =
    useState<BeehiivConnectionStatus>(initialConnectionStatus);
  const [connectionMessage, setConnectionMessage] = useState<string | null>(
    null,
  );

  const [espEnabled, setEspEnabled] = useState(initial?.espEnabled ?? false);
  const [espProvider, setEspProvider] = useState(
    initial?.espProvider || "BEEHIIV",
  );
  const [espListId, setEspListId] = useState(initial?.espListId || "");
  const [webinarApiKey, setWebinarApiKey] = useState("");
  const [clearWebinarApiKey, setClearWebinarApiKey] = useState(false);
  const [webinarConfigured, setWebinarConfigured] = useState(
    initial?.webinarApiKeyConfigured ?? false,
  );
  const [webinarLast4, setWebinarLast4] = useState(
    initial?.webinarApiKeyLast4 ?? null,
  );
  const [selectedFingerprint, setSelectedFingerprint] = useState(
    divergenceGroups[0]?.fingerprintKey ?? "",
  );

  const handleSave = (formData: FormData) => {
    setError(null);
    setSuccess(null);
    startTransition(async () => {
      const result = await updateSiteEspConfigAction(formData);
      if (result.success) {
        setSuccess("Deployment ESP settings saved");
        setWebinarApiKey("");
        setClearWebinarApiKey(false);
        if (result.settings) {
          setWebinarConfigured(result.settings.webinarApiKeyConfigured);
          setWebinarLast4(result.settings.webinarApiKeyLast4);
          setEspEnabled(result.settings.espEnabled);
          setEspProvider(result.settings.espProvider || "BEEHIIV");
          setEspListId(result.settings.espListId || "");
        }
        router.refresh();
      } else {
        setError(result.error || "Failed to save");
      }
    });
  };

  const handleResolveDivergence = () => {
    if (!selectedFingerprint) {
      setError("Select which event configuration becomes the deployment default");
      return;
    }
    setError(null);
    setSuccess(null);
    startTransition(async () => {
      const result = await resolveEspDivergenceAction(selectedFingerprint);
      if (result.success) {
        setSuccess("Deployment default seeded from the selected event configuration");
        router.refresh();
      } else {
        setError(result.error || "Failed to resolve divergence");
      }
    });
  };

  const handleTest = async () => {
    setIsTesting(true);
    setError(null);
    setConnectionMessage(null);
    try {
      const result = await testSiteBeehiivConnectionAction(espListId || null);
      setConnectionStatus(result.status);
      setConnectionMessage(result.message);
      if (result.status === "connected") {
        setSuccess(result.message);
      } else if (result.status !== "not_configured") {
        setError(result.message);
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Connection test failed";
      setConnectionStatus("error");
      setConnectionMessage(message);
      setError(message);
    } finally {
      setIsTesting(false);
    }
  };

  if (mode === "divergent") {
    return (
      <section
        aria-labelledby="esp-divergence-heading"
        className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-5"
      >
        <h2
          id="esp-divergence-heading"
          className="text-lg font-semibold text-amber-100"
        >
          Multiple ESP configurations found
        </h2>
        <p className="mt-2 text-sm leading-6 text-amber-100/90">
          {divergenceGroups.length} events (or groups of events) have different
          ESP / webinar settings. ConferenceOS will not silently pick a default
          — choose which combination becomes the deployment-wide binding. Legacy
          per-event values are left untouched until you decide.
        </p>

        {error && (
          <p role="alert" className="mt-3 text-sm text-red-300">
            {error}
          </p>
        )}
        {success && (
          <p role="status" className="mt-3 text-sm text-green-300">
            {success}
          </p>
        )}

        <fieldset className="mt-4 space-y-3">
          <legend className="sr-only">
            Choose deployment ESP configuration
          </legend>
          {divergenceGroups.map((group) => (
            <label
              key={group.fingerprintKey}
              className="flex cursor-pointer gap-3 rounded-lg border border-amber-500/30 bg-gray-900/40 p-4 hover:border-amber-400/50"
            >
              <input
                type="radio"
                name="esp-divergence"
                value={group.fingerprintKey}
                checked={selectedFingerprint === group.fingerprintKey}
                onChange={() => setSelectedFingerprint(group.fingerprintKey)}
                className="mt-1 h-4 w-4 border-gray-600 bg-slate-700 text-blue-600"
              />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-white">
                  {group.espEnabled ? "Enabled" : "Disabled"}
                  {" · "}
                  {group.espProvider ?? "No provider"}
                  {group.espListId ? (
                    <span className="ml-2 font-mono text-gray-400">
                      {group.espListId}
                    </span>
                  ) : null}
                  {group.hasWebinarApiKey ? (
                    <span className="ml-2 text-xs text-amber-200/80">
                      · webinar key present
                    </span>
                  ) : null}
                </span>
                <span className="mt-1 block text-xs text-gray-400">
                  Events:{" "}
                  {group.events.map((e) => e.name).join(", ")}
                </span>
              </span>
            </label>
          ))}
        </fieldset>

        <button
          type="button"
          onClick={handleResolveDivergence}
          disabled={isPending || !selectedFingerprint}
          className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isPending ? (
            <span className="inline-flex items-center gap-2">
              <LoadingSpinner /> Applying…
            </span>
          ) : (
            "Use selected configuration as deployment default"
          )}
        </button>
      </section>
    );
  }

  return (
    <section
      aria-labelledby="esp-site-binding-heading"
      className="rounded-xl border border-gray-700 bg-gray-800/60 p-5"
    >
      <h2
        id="esp-site-binding-heading"
        className="text-sm font-semibold uppercase tracking-wide text-gray-400"
      >
        Deployment ESP binding
      </h2>
      <p className="mt-2 text-sm text-gray-400">
        Provider, list/publication ID, and enablement apply to every event.
        Beehiiv API keys stay in deployment env; the optional webinar provider
        API key is stored sealed at rest on this singleton only.
      </p>

      {autoBackfilled && (
        <p
          role="status"
          className="mt-3 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-sm text-blue-100"
        >
          Seeded automatically from the single consistent per-event ESP
          configuration found during migration.
        </p>
      )}

      {error && (
        <p role="alert" className="mt-3 text-sm text-red-400">
          {error}
        </p>
      )}
      {success && (
        <p role="status" className="mt-3 text-sm text-green-400">
          {success}
        </p>
      )}

      <dl className="mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
            Beehiiv env API key
          </dt>
          <dd className="mt-1 text-sm text-gray-200">{apiKeyLabel}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
            Connection status
          </dt>
          <dd className="mt-1">
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${statusBadgeClasses(connectionStatus)}`}
            >
              {statusLabel(connectionStatus)}
            </span>
            {connectionMessage && (
              <p className="mt-1 text-xs text-gray-500">{connectionMessage}</p>
            )}
          </dd>
        </div>
      </dl>

      <form action={handleSave} id={formId} className="mt-6 space-y-5">
        <div>
          <label
            htmlFor={`${formId}-enabled`}
            className="flex items-center gap-3 text-sm font-medium text-gray-200"
          >
            <input
              id={`${formId}-enabled`}
              type="checkbox"
              name="espEnabled"
              checked={espEnabled}
              onChange={(e) => setEspEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-gray-600 bg-slate-700 text-blue-600 focus-visible:ring-2 focus-visible:ring-blue-400"
            />
            Enable ESP integration for this deployment
          </label>
        </div>

        <div>
          <label
            htmlFor={`${formId}-provider`}
            className="mb-2 block text-sm font-medium text-gray-300"
          >
            Provider
          </label>
          <select
            id={`${formId}-provider`}
            name="espProvider"
            value={espProvider}
            onChange={(e) => setEspProvider(e.target.value as EspProvider)}
            className="w-full rounded border border-slate-600 bg-slate-700 px-3 py-2 text-white focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            <option value="BEEHIIV">Beehiiv (primary)</option>
            <option value="KIT">Kit</option>
            <option value="MAILCHIMP">Mailchimp</option>
            <option value="ACTIVECAMPAIGN">ActiveCampaign</option>
            <option value="HUBSPOT">HubSpot</option>
            <option value="SENDGRID">SendGrid</option>
            <option value="CUSTOM">Custom</option>
          </select>
        </div>

        <div>
          <label
            htmlFor={`${formId}-list`}
            className="mb-2 block text-sm font-medium text-gray-300"
          >
            Publication / list ID
          </label>
          <input
            id={`${formId}-list`}
            type="text"
            name="espListId"
            value={espListId}
            onChange={(e) => setEspListId(e.target.value)}
            placeholder="e.g. pub_…"
            autoComplete="off"
            className="w-full rounded border border-slate-600 bg-slate-700 px-3 py-2 font-mono text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          />
        </div>

        <div className="rounded-lg border border-slate-600 bg-slate-900/50 p-4">
          <p className="text-sm font-medium text-gray-200">
            Webinar provider API key
          </p>
          <p className="mt-1 text-xs text-gray-500">
            Optional. Sealed at rest with field encryption. Never shown in full
            after save.
          </p>
          {webinarConfigured && !clearWebinarApiKey && (
            <p className="mt-2 text-sm text-gray-300">
              ••••••••
              {webinarLast4 ? (
                <span className="ml-1 font-mono text-gray-400">
                  ending {webinarLast4}
                </span>
              ) : (
                <span className="ml-1 text-gray-400">saved</span>
              )}
              {" — enter a new key to replace"}
            </p>
          )}
          <label
            htmlFor={`${formId}-webinar`}
            className="mt-3 mb-1 block text-xs font-medium text-gray-400"
          >
            {webinarConfigured ? "Replace key" : "Set key"}
          </label>
          <input
            id={`${formId}-webinar`}
            type="password"
            name="webinarApiKey"
            value={webinarApiKey}
            onChange={(e) => setWebinarApiKey(e.target.value)}
            autoComplete="new-password"
            placeholder={
              webinarConfigured
                ? "•••••••• (leave blank to keep)"
                : "Webinar API key"
            }
            disabled={clearWebinarApiKey}
            className="w-full rounded border border-slate-600 bg-slate-700 px-3 py-2 font-mono text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-50"
          />
          {webinarConfigured && (
            <label className="mt-3 flex items-center gap-2 text-sm text-gray-300">
              <input
                type="checkbox"
                name="clearWebinarApiKey"
                checked={clearWebinarApiKey}
                onChange={(e) => setClearWebinarApiKey(e.target.checked)}
                className="h-4 w-4 rounded border-gray-600 bg-slate-700 text-blue-600"
              />
              Clear saved webinar API key
            </label>
          )}
        </div>

        {!apiKeyConfigured && (
          <div
            role="status"
            className="rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-sm text-amber-200"
          >
            Set{" "}
            <code className="rounded bg-black/30 px-1">BEEHIIV_API_KEY</code> in
            the deployment environment for live Beehiiv sync. Site binding can
            still be saved.
          </div>
        )}

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={handleTest}
            disabled={isTesting || espProvider !== "BEEHIIV"}
            className="rounded-lg border border-slate-500 bg-slate-700 px-4 py-2 text-sm font-medium text-white hover:bg-slate-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isTesting ? (
              <span className="inline-flex items-center gap-2">
                <LoadingSpinner /> Testing…
              </span>
            ) : (
              "Test Beehiiv connection"
            )}
          </button>
          <button
            type="submit"
            disabled={isPending}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isPending ? (
              <span className="inline-flex items-center gap-2">
                <LoadingSpinner /> Saving…
              </span>
            ) : (
              "Save deployment settings"
            )}
          </button>
        </div>
      </form>
    </section>
  );
}
