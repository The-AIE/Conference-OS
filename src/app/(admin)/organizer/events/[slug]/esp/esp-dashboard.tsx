"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { bulkSyncAction, testBeehiivConnectionAction } from "./actions";
import LoadingSpinner from "@/components/loading-spinner";
import type { BeehiivConnectionStatus } from "@/lib/esp/beehiiv-connection";
import type {
  FieldMappingRule,
  SourceFieldDescriptor,
} from "@/lib/esp/field-mapping";
import type { BeehiivSignupFlowSummary } from "@/lib/esp/providers/beehiiv";
import CfpSubmissionTagsEditor from "./cfp-submission-tags-editor";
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
  initialCfpSubmissionTags?: string[];
  /** Shown as placeholder and help text when the tag list is blank. */
  cfpSubmissionTagDefault?: string;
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
  initialCfpSubmissionTags = [],
  cfpSubmissionTagDefault = "",
}: EspDashboardProps) {
  const router = useRouter();
  const [isSyncing, setIsSyncing] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] =
    useState<BeehiivConnectionStatus>(initialConnectionStatus);
  const [connectionMessage, setConnectionMessage] = useState<string | null>(
    null,
  );

  const handleTestConnection = async () => {
    setIsTesting(true);
    setError(null);
    setSuccess(null);
    setConnectionMessage(null);

    try {
      const result = await testBeehiivConnectionAction(
        event.slug,
        event.espListId,
      );
      setConnectionStatus(result.status);
      setConnectionMessage(result.message);
      if (result.status === "connected") {
        setSuccess(result.message);
      } else if (result.status === "not_configured") {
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

      {/* Deployment binding — read-only (#658) */}
      <div className="rounded-lg border border-slate-700 bg-slate-800/40 p-6">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-white">
              Deployment binding (read-only)
            </h2>
            <p className="mt-1 text-sm text-gray-400">
              Provider, enablement, and list ID are site-wide. Edit under{" "}
              <Link
                href="/organizer/admin/esp"
                className="text-blue-400 hover:text-blue-300"
              >
                Site Admin → ESP
              </Link>
              . The Beehiiv API key stays in the deployment environment only.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={isTesting || event.espProvider !== "BEEHIIV"}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-500 bg-slate-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isTesting ? (
                <span className="inline-flex items-center gap-2">
                  <LoadingSpinner /> Testing…
                </span>
              ) : (
                "Test connection"
              )}
            </button>
            <Link
              href="/organizer/admin/esp"
              className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              Edit site ESP
            </Link>
          </div>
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
            in the environment to enable live sync.
          </div>
        )}
      </div>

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

      <CfpSubmissionTagsEditor
        eventSlug={event.slug}
        initialTags={initialCfpSubmissionTags}
        defaultTag={cfpSubmissionTagDefault}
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
