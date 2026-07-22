"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { bulkSyncAction, updateEspConfigAction } from "./actions";
import LoadingSpinner from "@/components/loading-spinner";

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
}

export default function EspDashboard({
  event,
  stats,
  recentSyncs,
}: EspDashboardProps) {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleUpdateConfig = async (formData: FormData) => {
    setIsLoading(true);
    setError(null);
    setSuccess(null);

    try {
      const result = await updateEspConfigAction(formData, event.slug);
      if (result.success) {
        setSuccess("ESP configuration updated successfully");
        router.refresh();
      } else {
        setError(result.error || "Failed to update configuration");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "An unexpected error occurred"
      );
    } finally {
      setIsLoading(false);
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
          `Sync completed: ${result.synced}/${result.total} registrations synced`
        );
        router.refresh();
      } else {
        setError(result.error || "Bulk sync failed");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "An unexpected error occurred"
      );
    } finally {
      setIsSyncing(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Alert Messages */}
      {error && (
        <div className="rounded-lg bg-red-500/10 border border-red-500/20 p-4">
          <p className="text-red-400">{error}</p>
        </div>
      )}
      {success && (
        <div className="rounded-lg bg-green-500/10 border border-green-500/20 p-4">
          <p className="text-green-400">{success}</p>
        </div>
      )}

      {/* Configuration Card */}
      <div className="rounded-lg bg-slate-800/40 border border-slate-700 p-6">
        <h2 className="text-lg font-semibold text-white mb-4">Configuration</h2>

        <form
          action={handleUpdateConfig}
          className="space-y-4"
        >
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-2">
                Enable ESP Integration
              </label>
              <input
                type="checkbox"
                name="espEnabled"
                defaultChecked={event.espEnabled}
                className="h-4 w-4 rounded border-gray-600 bg-slate-700 text-blue-600"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-2">
                Provider
              </label>
              <select
                name="espProvider"
                defaultValue={event.espProvider || ""}
                className="w-full px-3 py-2 rounded bg-slate-700 border border-slate-600 text-white focus:outline-none focus:border-blue-500"
              >
                <option value="">Select a provider</option>
                <option value="BEEHIIV">Beehiiv</option>
                <option value="KIT">Kit</option>
                <option value="MAILCHIMP">Mailchimp</option>
              </select>
            </div>

            <div className="col-span-2">
              <label className="block text-sm font-medium text-gray-300 mb-2">
                List ID
              </label>
              <input
                type="text"
                name="espListId"
                defaultValue={event.espListId || ""}
                placeholder="Enter your ESP list ID"
                className="w-full px-3 py-2 rounded bg-slate-700 border border-slate-600 text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white font-medium disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {isLoading ? <LoadingSpinner /> : "Update Configuration"}
          </button>
        </form>
      </div>

      {/* Sync Statistics Card */}
      <div className="rounded-lg bg-slate-800/40 border border-slate-700 p-6">
        <h2 className="text-lg font-semibold text-white mb-4">
          Synchronization Status
        </h2>

        <div className="grid grid-cols-3 gap-4 mb-6">
          <div className="rounded bg-slate-700/50 p-4">
            <p className="text-gray-400 text-sm mb-1">Total Registrations</p>
            <p className="text-2xl font-bold text-white">
              {stats.totalRegistrations}
            </p>
          </div>

          <div className="rounded bg-green-500/10 p-4 border border-green-500/20">
            <p className="text-gray-400 text-sm mb-1">Synced</p>
            <p className="text-2xl font-bold text-green-400">
              {stats.syncedRegistrations}
            </p>
          </div>

          <div className="rounded bg-yellow-500/10 p-4 border border-yellow-500/20">
            <p className="text-gray-400 text-sm mb-1">Pending</p>
            <p className="text-2xl font-bold text-yellow-400">
              {stats.unsyncedRegistrations}
            </p>
          </div>
        </div>

        {stats.unsyncedRegistrations > 0 && (
          <button
            onClick={handleBulkSync}
            disabled={isSyncing || !event.espEnabled}
            className="w-full px-4 py-2 rounded bg-yellow-600 hover:bg-yellow-700 text-white font-medium disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-2"
          >
            {isSyncing && <LoadingSpinner />}
            Sync {stats.unsyncedRegistrations} Pending Registrations
          </button>
        )}

        {stats.unsyncedRegistrations === 0 && event.espEnabled && (
          <div className="rounded bg-green-500/10 border border-green-500/20 p-3 text-center">
            <p className="text-green-400 text-sm font-medium">
              All registrations are synced
            </p>
          </div>
        )}
      </div>

      {/* Recent Sync Logs */}
      <div className="rounded-lg bg-slate-800/40 border border-slate-700 p-6">
        <h2 className="text-lg font-semibold text-white mb-4">Recent Syncs</h2>

        {recentSyncs.length === 0 ? (
          <p className="text-gray-400">No sync activity yet</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-700">
                  <th className="text-left py-3 px-4 text-gray-400">Type</th>
                  <th className="text-left py-3 px-4 text-gray-400">Record</th>
                  <th className="text-left py-3 px-4 text-gray-400">Status</th>
                  <th className="text-left py-3 px-4 text-gray-400">Time</th>
                </tr>
              </thead>
              <tbody>
                {recentSyncs.map((sync) => (
                  <tr
                    key={sync.id}
                    className="border-b border-slate-700/50 hover:bg-slate-700/20"
                  >
                    <td className="py-3 px-4 text-gray-300">
                      {sync.recordType}
                    </td>
                    <td className="py-3 px-4 text-gray-300">
                      {sync.recordId.substring(0, 8)}...
                    </td>
                    <td className="py-3 px-4">
                      {sync.status === "SUCCESS" ? (
                        <span className="inline-flex items-center rounded-full bg-green-500/10 px-2 py-1 text-xs font-medium text-green-400 border border-green-500/20">
                          Success
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full bg-red-500/10 px-2 py-1 text-xs font-medium text-red-400 border border-red-500/20">
                          Failed
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-gray-400 text-xs">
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
