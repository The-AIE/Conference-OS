"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "radix-ui";
import { Settings2, X } from "lucide-react";
import {
  bulkSyncAction,
  testBeehiivConnectionAction,
  updateEspConfigAction,
} from "./actions";
import LoadingSpinner from "@/components/loading-spinner";
import type { BeehiivConnectionStatus } from "@/lib/esp/beehiiv-connection";
import type {
  FieldMappingRule,
  SourceFieldDescriptor,
} from "@/lib/esp/field-mapping";
import type { BeehiivSignupFlowSummary } from "@/lib/esp/providers/beehiiv";
import FieldMappingEditor from "./field-mapping-editor";
import SignupRoutingEditor from "./signup-routing-editor";

interface EspEvent {
  id: string;
  slug: string;
  name: string;
  espEnabled: boolean;
  espProvider: string | null;
  espListId: string | null;
}

interface SyncStats {
  totalRegistrations: number;
  syncedRegistrations: number;
  unsyncedRegistrations: number;
}

interface RecentSync {
  id: string;
  recordType: string;
  recordId: string;
  status: string;
  errorMessage: string | null;
  syncedAt: Date;
}

interface EspDashboardProps {
  event: EspEvent;
  stats: SyncStats;
  recentSyncs: RecentSync[];
  /** Env-gated key presence only — never the key value. */
  apiKeyConfigured: boolean;
  apiKeyLabel: string;
  initialConnectionStatus: BeehiivConnectionStatus;
  sourceFields: SourceFieldDescriptor[];
  initialFieldMappings: FieldMappingRule[];
  signupRoutingConnected: boolean;
  signupFlows: BeehiivSignupFlowSummary[];
  initialSelectedSignupFlowId: string | null;
  initialSelectedRegistrationFlowId?: string | null;
  signupFlowsError?: string;
}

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

export default function EspDashboard({
  event,
  stats,
  recentSyncs,
  apiKeyConfigured,
  apiKeyLabel,
  initialConnectionStatus,
  sourceFields,
  initialFieldMappings,
  signupRoutingConnected,
  signupFlows,
  initialSelectedSignupFlowId,
  initialSelectedRegistrationFlowId = null,
  signupFlowsError,
}: EspDashboardProps) {
  const router = useRouter();
  const formId = useId();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] =
    useState<BeehiivConnectionStatus>(initialConnectionStatus);
  const [connectionMessage, setConnectionMessage] = useState<string | null>(
    null,
  );
  const [draftListId, setDraftListId] = useState(event.espListId || "");
  const [draftProvider, setDraftProvider] = useState(
    event.espProvider || "BEEHIIV",
  );
  const [draftEnabled, setDraftEnabled] = useState(event.espEnabled);

  const openDialog = () => {
    setDraftListId(event.espListId || "");
    setDraftProvider(event.espProvider || "BEEHIIV");
    setDraftEnabled(event.espEnabled);
    setError(null);
    setSuccess(null);
    setDialogOpen(true);
  };

  const handleUpdateConfig = async (formData: FormData) => {
    setIsLoading(true);
    setError(null);
    setSuccess(null);

    try {
      const result = await updateEspConfigAction(formData, event.slug);
      if (result.success) {
        setSuccess("ESP configuration updated successfully");
        setDialogOpen(false);
        router.refresh();
      } else {
        setError(result.error || "Failed to update configuration");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "An unexpected error occurred",
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleTestConnection = async () => {
    setIsTesting(true);
    setError(null);
    setSuccess(null);
    setConnectionMessage(null);

    try {
      const result = await testBeehiivConnectionAction(
        event.slug,
        draftListId || event.espListId,
      );
      setConnectionStatus(result.status);
      setConnectionMessage(result.message);
      if (result.status === "connected") {
        setSuccess(result.message);
      } else if (result.status === "not_configured") {
        // Graceful degrade — informational, not a hard form error
        setError(null);
      } else {
        setError(result.message);
      }
    } catch (err) {
      setConnectionStatus("error");
      const message =
        err instanceof Error ? err.message : "Connection test failed";
      setConnectionMessage(message);
      setError(message);
    } finally {
      setIsTesting(false);
    }
  };

  const handleBulkSync = async () => {
    setIsSyncing(true);
    setError(null);
    setSuccess(null);

    try {
      const result = await bulkSyncAction(event.slug);
      if (result.success) {
        setSuccess(
          `Sync completed: ${result.synced}/${result.total} registrations synced`,
        );
        router.refresh();
      } else {
        setError(result.error || "Bulk sync failed");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "An unexpected error occurred",
      );
    } finally {
      setIsSyncing(false);
    }
  };

  const providerDisplay = event.espProvider || "None";

  return (
    <div className="space-y-6">
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/20 bg-red-500/10 p-4"
        >
          <p className="text-red-400">{error}</p>
        </div>
      )}
      {success && (
        <div
          role="status"
          className="rounded-lg border border-green-500/20 bg-green-500/10 p-4"
        >
          <p className="text-green-400">{success}</p>
        </div>
      )}

      {/* Configuration summary + dialog trigger */}
      <div className="rounded-lg border border-slate-700 bg-slate-800/40 p-6">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-white">Configuration</h2>
            <p className="mt-1 text-sm text-gray-400">
              Non-secret ESP settings for this event. The Beehiiv API key is
              managed only in the deployment environment.
            </p>
          </div>
          <button
            type="button"
            onClick={openDialog}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            <Settings2 aria-hidden="true" size={16} />
            Configure ESP
          </button>
        </div>

        <dl className="grid gap-4 sm:grid-cols-2">
          <div>
            <dt className="text-sm text-gray-400">Status</dt>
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
          <div>
            <dt className="text-sm text-gray-400">API key</dt>
            <dd className="mt-1 text-sm text-gray-200">{apiKeyLabel}</dd>
          </div>
          <div>
            <dt className="text-sm text-gray-400">Provider</dt>
            <dd className="mt-1 text-sm text-white">{providerDisplay}</dd>
          </div>
          <div>
            <dt className="text-sm text-gray-400">Enabled</dt>
            <dd className="mt-1 text-sm text-white">
              {event.espEnabled ? "Yes" : "No"}
            </dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-sm text-gray-400">Publication / list ID</dt>
            <dd className="mt-1 font-mono text-sm text-white">
              {event.espListId || (
                <span className="font-sans text-gray-500">Not set</span>
              )}
            </dd>
          </div>
        </dl>

        {!apiKeyConfigured && (
          <div
            role="status"
            className="mt-4 rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-sm text-amber-200"
          >
            Beehiiv is not configured in this deployment. Set{" "}
            <code className="rounded bg-black/30 px-1">BEEHIIV_API_KEY</code>{" "}
            in the environment to enable live sync. Event settings below can
            still be saved.
          </div>
        )}
      </div>

      <Dialog.Root open={dialogOpen} onOpenChange={setDialogOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-gray-700 bg-gray-800 shadow-2xl focus:outline-none">
            <header className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-gray-700 bg-gray-800 p-6">
              <div>
                <Dialog.Title className="text-xl font-bold text-white">
                  Configure ESP
                </Dialog.Title>
                <Dialog.Description className="mt-1 text-sm text-gray-400">
                  Set the provider, publication/list ID, and enablement for this
                  event. API keys are never entered here.
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close ESP configuration"
                  className="rounded-md p-1 text-gray-400 transition hover:bg-gray-700 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  <X aria-hidden="true" size={24} />
                </button>
              </Dialog.Close>
            </header>

            <form
              id={formId}
              action={handleUpdateConfig}
              className="space-y-5 p-6"
            >
              <div>
                <label
                  htmlFor={`${formId}-enabled`}
                  className="flex items-center gap-3 text-sm font-medium text-gray-200"
                >
                  <input
                    id={`${formId}-enabled`}
                    type="checkbox"
                    name="espEnabled"
                    checked={draftEnabled}
                    onChange={(e) => setDraftEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-gray-600 bg-slate-700 text-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                  />
                  Enable ESP integration for this event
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
                  value={draftProvider}
                  onChange={(e) => setDraftProvider(e.target.value)}
                  className="w-full rounded border border-slate-600 bg-slate-700 px-3 py-2 text-white focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  <option value="BEEHIIV">Beehiiv (primary)</option>
                  <option value="KIT">Kit</option>
                  <option value="MAILCHIMP">Mailchimp</option>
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
                  value={draftListId}
                  onChange={(e) => setDraftListId(e.target.value)}
                  placeholder="e.g. pub_…"
                  autoComplete="off"
                  className="w-full rounded border border-slate-600 bg-slate-700 px-3 py-2 font-mono text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                />
                <p className="mt-1 text-xs text-gray-500">
                  For Beehiiv, this is the publication ID used for contact sync.
                </p>
              </div>

              <div className="rounded-lg border border-slate-600 bg-slate-900/50 p-4">
                <p className="text-sm font-medium text-gray-200">API key</p>
                <p className="mt-1 text-sm text-gray-400">{apiKeyLabel}</p>
                <p className="mt-2 text-xs text-gray-500">
                  Keys are set only via deployment environment variables
                  (BEEHIIV_API_KEY). They cannot be entered or stored in this
                  dialog.
                </p>
              </div>
            </form>

            <footer className="sticky bottom-0 flex flex-col-reverse gap-3 border-t border-gray-700 bg-gray-800 p-6 sm:flex-row sm:justify-end">
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="rounded-lg bg-gray-700 px-4 py-2 font-medium text-white transition hover:bg-gray-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  Cancel
                </button>
              </Dialog.Close>
              <button
                type="button"
                onClick={handleTestConnection}
                disabled={isTesting || draftProvider !== "BEEHIIV"}
                title={
                  draftProvider !== "BEEHIIV"
                    ? "Connection test is available for Beehiiv only"
                    : undefined
                }
                className="rounded-lg border border-slate-500 bg-slate-700 px-4 py-2 font-medium text-white transition hover:bg-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isTesting ? (
                  <span className="inline-flex items-center gap-2">
                    <LoadingSpinner /> Testing…
                  </span>
                ) : (
                  "Test connection"
                )}
              </button>
              <button
                type="submit"
                form={formId}
                disabled={isLoading}
                className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white transition hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isLoading ? (
                  <span className="inline-flex items-center gap-2">
                    <LoadingSpinner /> Saving…
                  </span>
                ) : (
                  "Save settings"
                )}
              </button>
            </footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <FieldMappingEditor
        eventSlug={event.slug}
        sourceFields={sourceFields}
        initialMappings={initialFieldMappings}
        // Mappings are stored regardless of provider (so switching TO
        // Beehiiv later doesn't lose earlier setup), but only actually
        // applied by syncRegistration() while Beehiiv is selected — surface
        // that plainly rather than let "saved" look like "active" for
        // Kit/Mailchimp events (#80 code review).
        isActiveProvider={event.espProvider === "BEEHIIV"}
        providerDisplay={providerDisplay}
      />

      <SignupRoutingEditor
        eventSlug={event.slug}
        connected={signupRoutingConnected}
        signupFlows={signupFlows}
        initialSelectedFlowId={initialSelectedSignupFlowId}
        initialSelectedRegistrationFlowId={initialSelectedRegistrationFlowId}
        flowsError={signupFlowsError}
      />

      {/* Sync Statistics Card */}
      <div className="rounded-lg border border-slate-700 bg-slate-800/40 p-6">
        <h2 className="mb-4 text-lg font-semibold text-white">
          Synchronization Status
        </h2>

        <div className="mb-6 grid grid-cols-3 gap-4">
          <div className="rounded bg-slate-700/50 p-4">
            <p className="mb-1 text-sm text-gray-400">Total Registrations</p>
            <p className="text-2xl font-bold text-white">
              {stats.totalRegistrations}
            </p>
          </div>

          <div className="rounded border border-green-500/20 bg-green-500/10 p-4">
            <p className="mb-1 text-sm text-gray-400">Synced</p>
            <p className="text-2xl font-bold text-green-400">
              {stats.syncedRegistrations}
            </p>
          </div>

          <div className="rounded border border-yellow-500/20 bg-yellow-500/10 p-4">
            <p className="mb-1 text-sm text-gray-400">Pending</p>
            <p className="text-2xl font-bold text-yellow-400">
              {stats.unsyncedRegistrations}
            </p>
          </div>
        </div>

        {stats.unsyncedRegistrations > 0 && (
          <button
            type="button"
            onClick={handleBulkSync}
            disabled={isSyncing || !event.espEnabled || !apiKeyConfigured}
            className="flex w-full items-center justify-center gap-2 rounded bg-yellow-600 px-4 py-2 font-medium text-white transition-colors hover:bg-yellow-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-yellow-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSyncing && <LoadingSpinner />}
            Sync {stats.unsyncedRegistrations} Pending Registrations
          </button>
        )}

        {stats.unsyncedRegistrations === 0 && event.espEnabled && (
          <div className="rounded border border-green-500/20 bg-green-500/10 p-3 text-center">
            <p className="text-sm font-medium text-green-400">
              All registrations are synced
            </p>
          </div>
        )}
      </div>

      {/* Recent Sync Logs */}
      <div className="rounded-lg border border-slate-700 bg-slate-800/40 p-6">
        <h2 className="mb-4 text-lg font-semibold text-white">Recent Syncs</h2>

        {recentSyncs.length === 0 ? (
          <p className="text-gray-400">No sync activity yet</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-700">
                  <th className="px-4 py-3 text-left text-gray-400">Type</th>
                  <th className="px-4 py-3 text-left text-gray-400">Record</th>
                  <th className="px-4 py-3 text-left text-gray-400">Status</th>
                  <th className="px-4 py-3 text-left text-gray-400">Time</th>
                </tr>
              </thead>
              <tbody>
                {recentSyncs.map((sync) => (
                  <tr
                    key={sync.id}
                    className="border-b border-slate-700/50 hover:bg-slate-700/20"
                  >
                    <td className="px-4 py-3 text-gray-300">
                      {sync.recordType}
                    </td>
                    <td className="px-4 py-3 text-gray-300">
                      {sync.recordId.substring(0, 8)}...
                    </td>
                    <td className="px-4 py-3">
                      {sync.status === "SUCCESS" ? (
                        <span className="inline-flex items-center rounded-full border border-green-500/20 bg-green-500/10 px-2 py-1 text-xs font-medium text-green-400">
                          Success
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full border border-red-500/20 bg-red-500/10 px-2 py-1 text-xs font-medium text-red-400">
                          Failed
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-400">
                      {new Date(sync.syncedAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
