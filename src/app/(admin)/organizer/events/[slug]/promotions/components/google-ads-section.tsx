/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Link2, Pause, Play, Unlink } from "lucide-react";
import type { AdChannelConnectionState } from "@/lib/promotions/channels/types";
import type {
  AdsTogglesState,
  CampaignStatus,
  GoogleAdsCampaignRow,
} from "../promotions-client-types";

export function GoogleAdsSection({
  eventSlug,
  adsToggles,
  state,
  campaigns,
  statusColor,
  isPending,
  onToggle,
  onTest,
  onStatus,
}: {
  eventSlug: string;
  adsToggles: AdsTogglesState;
  state: AdChannelConnectionState | null;
  campaigns: GoogleAdsCampaignRow[];
  statusColor: string;
  isPending: boolean;
  onToggle: (enabled: boolean) => void;
  onTest: () => void;
  onStatus: (campaignId: string, status: CampaignStatus) => void;
}) {
  return (
    <section
      className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-3"
      aria-labelledby="google-ads-heading"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            id="google-ads-heading"
            className="text-sm font-semibold text-white flex items-center gap-2"
          >
            <Link2 className="size-4 text-amber-400" aria-hidden />
            Google Ads (Search campaigns)
          </h2>
          <p className={`mt-1 text-sm ${statusColor}`}>
            {(state?.status ?? "unknown").replace(/_/g, " ")}
            {state?.accountLabel ? ` · ${state.accountLabel}` : ""}
          </p>
          <p className="mt-1 max-w-2xl text-xs text-gray-400">
            {state?.statusDetail ?? "Connection state unavailable."}
          </p>
          {state?.missingEnv && state.missingEnv.length > 0 && (
            <p className="mt-1 text-xs text-amber-300/90">
              Missing: {state.missingEnv.join(", ")}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 text-sm text-gray-200">
            <input
              type="checkbox"
              role="switch"
              checked={adsToggles.googleAdsEnabled}
              disabled={isPending}
              onChange={(e) => onToggle(e.target.checked)}
              className="size-4 rounded border-gray-600"
              aria-label="Use Google Ads account for this site"
            />
            <span>
              {adsToggles.googleAdsEnabled ? "Account on" : "Account off"}
            </span>
          </label>
          {state?.configured && !state.connected && (
            <a
              href={`/api/integrations/google-ads/connect?eventSlug=${encodeURIComponent(eventSlug)}`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-500"
            >
              <Link2 className="size-3.5" aria-hidden />
              Connect Google Ads
            </a>
          )}
          {state?.connected && (
            <>
              <button
                type="button"
                onClick={onTest}
                disabled={isPending || !adsToggles.googleAdsEnabled}
                className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50"
              >
                Test connection
              </button>
              <form
                method="POST"
                action={`/api/integrations/google-ads/disconnect?eventSlug=${encodeURIComponent(eventSlug)}`}
              >
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700"
                >
                  <Unlink className="size-3.5" aria-hidden />
                  Disconnect
                </button>
              </form>
            </>
          )}
          {!state?.configured && (
            <span className="text-xs text-gray-500 self-center">
              Set GOOGLE_ADS_CLIENT_ID + GOOGLE_ADS_CLIENT_SECRET +
              GOOGLE_ADS_DEVELOPER_TOKEN (or refresh token + customer id) in
              deployment.
            </span>
          )}
        </div>
      </div>
      <p className="text-[11px] text-gray-500">
        Turn the account off to stop ConferenceOS from using Google Ads for
        connection tests or campaign status management. This page does not
        create Google campaigns — export the package and build Search ads in
        Google Ads. Keep package UTMs on final URLs.
      </p>

      {campaigns.length > 0 && (
        <div className="mt-3 overflow-x-auto rounded-lg border border-gray-700">
          <table className="min-w-full text-left text-xs text-gray-300">
            <thead className="bg-gray-900/80 text-gray-400">
              <tr>
                <th className="px-3 py-2 font-medium">Campaign</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Landing (UTM)</th>
                <th className="px-3 py-2 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {campaigns.map((c) => (
                <tr key={c.id} className="border-t border-gray-800">
                  <td className="px-3 py-2">
                    <div className="font-medium text-white">{c.name}</div>
                    <div className="text-[10px] text-gray-500">
                      GA {c.googleCampaignId}
                      {typeof c.adGroupCount === "number"
                        ? ` · ${c.adGroupCount} ad group(s)`
                        : ""}
                      {typeof c.adCount === "number"
                        ? ` · ${c.adCount} ad(s)`
                        : ""}
                    </div>
                  </td>
                  <td className="px-3 py-2">{c.status}</td>
                  <td className="px-3 py-2 max-w-[220px]">
                    <a
                      href={c.landingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="break-all text-blue-400 hover:underline"
                    >
                      {c.landingUrl}
                    </a>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        disabled={isPending || !adsToggles.googleAdsEnabled}
                        title={
                          !adsToggles.googleAdsEnabled
                            ? "Google Ads is turned off for this site"
                            : undefined
                        }
                        onClick={() => onStatus(c.id, "ACTIVE")}
                        className="inline-flex items-center gap-1 rounded border border-gray-600 px-2 py-1 hover:bg-gray-800 disabled:opacity-50"
                      >
                        <Play className="size-3" aria-hidden />
                        Active
                      </button>
                      <button
                        type="button"
                        disabled={isPending || !adsToggles.googleAdsEnabled}
                        title={
                          !adsToggles.googleAdsEnabled
                            ? "Google Ads is turned off for this site"
                            : undefined
                        }
                        onClick={() => onStatus(c.id, "PAUSED")}
                        className="inline-flex items-center gap-1 rounded border border-gray-600 px-2 py-1 hover:bg-gray-800 disabled:opacity-50"
                      >
                        <Pause className="size-3" aria-hidden />
                        Pause
                      </button>
                    </div>
                    {c.lastError && (
                      <p className="mt-1 text-[10px] text-red-400">
                        {c.lastError}
                      </p>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
