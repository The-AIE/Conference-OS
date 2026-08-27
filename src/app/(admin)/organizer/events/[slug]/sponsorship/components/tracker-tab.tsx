'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { InventoryItem, InventoryKpis } from "@/lib/services/sponsorship";
import { setInventoryCommitmentAction, setProspectusAvailabilityAction } from "../actions";
import { dollars, type RunFn } from "./_shared";

export function TrackerTab({
  eventId,
  slug,
  items,
  kpis,
  showProspectusAvailability,
  run,
  isPending,
}: {
  eventId: string;
  slug: string;
  items: InventoryItem[];
  kpis: InventoryKpis;
  showProspectusAvailability: boolean;
  run: RunFn;
  isPending: boolean;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const item of items) {
      init[`${item.itemKind}:${item.itemId}`] = String(item.committed);
    }
    return init;
  });

  // Keep drafts in sync when server data refreshes after save.
  const serverKey = items.map((i) => `${i.itemKind}:${i.itemId}:${i.committed}`).join('|');
  useEffect(() => {
    const next: Record<string, string> = {};
    for (const item of items) {
      next[`${item.itemKind}:${item.itemId}`] = String(item.committed);
    }
    setDrafts(next);
    // serverKey captures committed values so we only reset after a successful save refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: re-sync on server committed snapshot only
  }, [serverKey]);

  const pctLabel =
    kpis.soldThroughPct == null
      ? '—'
      : `${Math.round(kpis.soldThroughPct * 1000) / 10}%`;

  const inputClass =
    'w-20 rounded-lg border border-gray-600 bg-gray-800 px-2 py-1.5 text-sm text-white text-right focus:border-blue-500 focus:outline-none';

  const saveCommitted = (item: InventoryItem) => {
    const key = `${item.itemKind}:${item.itemId}`;
    const raw = drafts[key] ?? String(item.committed);
    const value = Math.max(0, Math.floor(Number(raw)));
    if (Number.isNaN(value)) return;
    if (value === item.committed) return;
    run(() => setInventoryCommitmentAction(slug, eventId, item.itemKind, item.itemId, value));
  };

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h3 className="font-semibold text-white">Public prospectus availability</h3>
          <p className="text-xs text-gray-400 mt-1">
            When on, the public prospectus shows &quot;X of Y available&quot; / Sold out on levels and add-ons. Default is off.
          </p>
        </div>
        <label className="flex items-center gap-3 text-sm text-gray-200 shrink-0">
          <span className={showProspectusAvailability ? 'text-emerald-300' : 'text-gray-400'}>
            {showProspectusAvailability ? 'Showing availability' : 'Hidden'}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={showProspectusAvailability}
            disabled={isPending}
            onClick={() =>
              run(() => setProspectusAvailabilityAction(slug, eventId, !showProspectusAvailability))
            }
            className={`relative h-7 w-12 rounded-full transition-colors ${
              showProspectusAvailability ? 'bg-blue-600' : 'bg-gray-600'
            } disabled:opacity-50`}
          >
            <span
              className={`absolute top-0.5 left-0.5 h-6 w-6 rounded-full bg-white transition-transform ${
                showProspectusAvailability ? 'translate-x-5' : ''
              }`}
            />
          </button>
        </label>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard label="Committed $" value={dollars(kpis.totalCommittedRevenue)} />
        <KpiCard label="Potential $" value={dollars(kpis.totalPotentialRevenue)} />
        <KpiCard label="Remaining opportunity" value={dollars(kpis.remainingOpportunity)} />
        <KpiCard label="Sold-through" value={pctLabel} />
      </div>

      <div className="rounded-xl border border-gray-700 bg-gray-800/60 overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b border-gray-700 text-left text-xs text-gray-400">
              <th className="px-4 py-3 font-medium">Item</th>
              <th className="px-4 py-3 font-medium">Type</th>
              <th className="px-4 py-3 font-medium text-right">Price</th>
              <th className="px-4 py-3 font-medium text-right">Capacity</th>
              <th className="px-4 py-3 font-medium text-right">Committed</th>
              <th className="px-4 py-3 font-medium text-right">Remaining</th>
              <th className="px-4 py-3 font-medium text-right">Committed $</th>
              <th className="px-4 py-3 font-medium text-right">Potential $</th>
              <th className="px-4 py-3 font-medium text-right">% Sold</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const key = `${item.itemKind}:${item.itemId}`;
              return (
                <tr key={key} className="border-b border-gray-800 last:border-0">
                  <td className="px-4 py-2.5 text-white font-medium">{item.name}</td>
                  <td className="px-4 py-2.5 text-gray-400">
                    {item.itemKind === 'TIER' ? 'Level' : 'Add-on'}
                    {item.price === 0 && (
                      <span className="ml-2 rounded-full bg-gray-700 px-1.5 py-0.5 text-[10px] text-gray-300">
                        Comped
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right text-blue-400">{dollars(item.price)}</td>
                  <td className="px-4 py-2.5 text-right text-gray-300">
                    {item.capacity == null ? 'open' : item.capacity}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <input
                      type="number"
                      min={0}
                      className={inputClass}
                      value={drafts[key] ?? String(item.committed)}
                      disabled={isPending}
                      onChange={(e) => setDrafts({ ...drafts, [key]: e.target.value })}
                      onBlur={() => saveCommitted(item)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.currentTarget.blur();
                        }
                      }}
                      aria-label={`Committed count for ${item.name}`}
                    />
                  </td>
                  <td className="px-4 py-2.5 text-right text-gray-300">
                    {item.remaining == null ? '—' : item.remaining}
                  </td>
                  <td className="px-4 py-2.5 text-right text-gray-200">{dollars(item.committedRevenue)}</td>
                  <td className="px-4 py-2.5 text-right text-gray-200">
                    {item.potentialRevenue == null ? 'open' : dollars(item.potentialRevenue)}
                  </td>
                  <td className="px-4 py-2.5 text-right text-gray-300">
                    {item.pctSold == null ? '—' : `${Math.round(item.pctSold * 1000) / 10}%`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {items.length === 0 && (
          <p className="p-8 text-center text-gray-400 text-sm">
            No LEVEL tiers or active add-ons yet. Add levels and add-ons first; organizing sponsors are excluded from revenue tracking.
          </p>
        )}
      </div>
      <p className="text-xs text-gray-500">
        Committed is your forecast/pipeline (not live signups). Community Partner / $0 tiers show as $0 revenue and are excluded from sold-through %. Open (uncapped) levels show &quot;open&quot; for potential.
      </p>
    </div>
  );
}

function KpiCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-gray-700 bg-gray-800/60 px-4 py-3">
      <p className="text-xs text-gray-400">{label}</p>
      <p className="mt-1 text-lg font-semibold text-white tabular-nums">{value}</p>
    </div>
  );
}
