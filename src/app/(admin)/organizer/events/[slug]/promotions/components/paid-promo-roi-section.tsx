/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Loader2, RefreshCw } from "lucide-react";
import type { AttributionSummary } from "../promotions-client-types";

export function PaidPromoRoiSection({
  attribution,
  isPending,
  onSyncSpend,
}: {
  attribution: AttributionSummary;
  isPending: boolean;
  onSyncSpend: () => void;
}) {
  return (
    <section
      className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-4"
      aria-labelledby="paid-promo-roi-heading"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            id="paid-promo-roi-heading"
            className="text-sm font-semibold text-white"
          >
            Paid promo ROI (cost per registration)
          </h2>
          <p className="mt-1 max-w-2xl text-xs text-gray-400">
            Last-touch UTM attribution for paid sources/mediums, joined to
            channel spend snapshots. Missing spend still shows attributed
            registrations — CPR appears when insights sync.
          </p>
        </div>
        <button
          type="button"
          onClick={onSyncSpend}
          disabled={isPending}
          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50"
        >
          {isPending ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <RefreshCw className="size-3.5" aria-hidden />
          )}
          Refresh spend
        </button>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-gray-700 bg-gray-900/50 p-3">
          <p className="text-[10px] uppercase tracking-wider text-gray-500">
            Paid registrations
          </p>
          <p className="mt-1 text-xl font-semibold text-white">
            {attribution.totals.registrationsLabel}
          </p>
        </div>
        <div className="rounded-lg border border-gray-700 bg-gray-900/50 p-3">
          <p className="text-[10px] uppercase tracking-wider text-gray-500">
            Spend (synced)
          </p>
          <p className="mt-1 text-xl font-semibold text-white">
            {attribution.totals.spendLabel}
          </p>
        </div>
        <div className="rounded-lg border border-gray-700 bg-gray-900/50 p-3">
          <p className="text-[10px] uppercase tracking-wider text-gray-500">
            Cost / registration
          </p>
          <p className="mt-1 text-xl font-semibold text-emerald-300">
            {attribution.totals.cprLabel}
          </p>
        </div>
      </div>

      {attribution.byChannel.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-gray-700">
          <table className="min-w-full text-left text-xs text-gray-300">
            <thead className="bg-gray-900/80 text-gray-400">
              <tr>
                <th className="px-3 py-2 font-medium">Channel</th>
                <th className="px-3 py-2 font-medium">Spend</th>
                <th className="px-3 py-2 font-medium">Regs</th>
                <th className="px-3 py-2 font-medium">CPR</th>
                <th className="px-3 py-2 font-medium">Revenue</th>
                <th className="px-3 py-2 font-medium">ROAS</th>
              </tr>
            </thead>
            <tbody>
              {attribution.byChannel.map((row) => (
                <tr key={row.channel} className="border-t border-gray-800">
                  <td className="px-3 py-2 font-medium capitalize text-white">
                    {row.channel}
                  </td>
                  <td className="px-3 py-2">{row.spendLabel}</td>
                  <td className="px-3 py-2">{row.registrations}</td>
                  <td className="px-3 py-2 text-emerald-300">{row.cprLabel}</td>
                  <td className="px-3 py-2">{row.revenueLabel}</td>
                  <td className="px-3 py-2">{row.roasLabel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {attribution.rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-gray-700">
          <table className="min-w-full text-left text-xs text-gray-300">
            <thead className="bg-gray-900/80 text-gray-400">
              <tr>
                <th className="px-3 py-2 font-medium">Campaign (UTM)</th>
                <th className="px-3 py-2 font-medium">Source / medium</th>
                <th className="px-3 py-2 font-medium">Spend</th>
                <th className="px-3 py-2 font-medium">Regs</th>
                <th className="px-3 py-2 font-medium">CPR</th>
              </tr>
            </thead>
            <tbody>
              {attribution.rows.map((row) => (
                <tr key={row.key} className="border-t border-gray-800">
                  <td className="px-3 py-2">
                    <div className="font-medium text-white">{row.campaign}</div>
                    <div className="text-[10px] capitalize text-gray-500">
                      {row.channel}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    {row.source} / {row.medium}
                  </td>
                  <td className="px-3 py-2">{row.spendLabel}</td>
                  <td className="px-3 py-2">{row.registrationsLabel}</td>
                  <td className="px-3 py-2 text-emerald-300">{row.cprLabel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {attribution.campaignPages.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-gray-700">
          <table className="min-w-full text-left text-xs text-gray-300">
            <thead className="bg-gray-900/80 text-gray-400">
              <tr>
                <th className="px-3 py-2 font-medium">Campaign page</th>
                <th className="px-3 py-2 font-medium">UTM campaign</th>
                <th className="px-3 py-2 font-medium">Regs</th>
                <th className="px-3 py-2 font-medium">With click ID</th>
              </tr>
            </thead>
            <tbody>
              {attribution.campaignPages.map((row) => (
                <tr key={row.pageId} className="border-t border-gray-800">
                  <td className="px-3 py-2">
                    <div className="font-medium text-white">{row.title}</div>
                    <div className="text-[10px] text-gray-500">/{row.slug}</div>
                  </td>
                  <td className="px-3 py-2">
                    {row.utmCampaignDefault ?? "—"}
                  </td>
                  <td className="px-3 py-2">{row.registrations}</td>
                  <td className="px-3 py-2">{row.clickIdRegistrations}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {attribution.byChannel.length === 0 &&
        attribution.rows.length === 0 &&
        attribution.campaignPages.length === 0 && (
        <p className="text-sm text-gray-400">
          No paid-promo attributed registrations yet. Generate assets with
          consistent UTMs and drive traffic — this table fills as people
          register from paid campaigns.
        </p>
      )}

      {attribution.notes.length > 0 && (
        <ul className="space-y-1 text-[11px] text-amber-200/80">
          {attribution.notes.slice(0, 3).map((note) => (
            <li key={note}>· {note}</li>
          ))}
        </ul>
      )}

      <p className="text-[11px] text-gray-500">
        Full export lives under Reports → Paid Promo ROI. Marketing Attribution
        covers all UTM traffic; this view is paid channels only.
      </p>
    </section>
  );
}
