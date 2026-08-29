/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Copy, Download, ExternalLink, Megaphone, Trash2 } from "lucide-react";
import { intentLabel } from "@/lib/promotions/types";
import type { AssetSetRow } from "../promotions-client-types";

function formatWhen(iso: string, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      ...(timeZone ? { timeZone } : {}),
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export function PromotionAssetBrowser({
  assetSets,
  selected,
  isPending,
  launchChannels,
  defaultDailyBudget,
  onSelect,
  onExport,
  onDelete,
  onCopyText,
  onLaunch,
}: {
  assetSets: AssetSetRow[];
  selected: AssetSetRow | null;
  isPending: boolean;
  /** Channels whose toggle is on AND connection is live (#1684). */
  launchChannels: { meta: boolean; linkedin: boolean; google: boolean };
  defaultDailyBudget: string;
  onSelect: (assetSetId: string) => void;
  onExport: (assetSetId: string) => void;
  onDelete: (assetSetId: string) => void;
  onCopyText: (text: string, label: string) => Promise<void>;
  onLaunch: (
    channel: "meta" | "linkedin" | "google",
    assetSetId: string,
  ) => void;
}) {
  return (
    <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
      <aside className="space-y-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
          Saved sets ({assetSets.length})
        </h2>
        {assetSets.length === 0 ? (
          <p className="text-sm text-gray-500">
            No assets yet. Run a playbook or generate a set above.
          </p>
        ) : (
          <ul className="space-y-1">
            {assetSets.map((set) => (
              <li key={set.id}>
                <button
                  type="button"
                  onClick={() => onSelect(set.id)}
                  className={`w-full rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                    selected?.id === set.id
                      ? "bg-purple-600/30 text-white border border-purple-500/50"
                      : "bg-gray-800/50 text-gray-300 hover:bg-gray-800 border border-transparent"
                  }`}
                >
                  <div className="font-medium">
                    {set.skillName ?? intentLabel(set.intent)}
                  </div>
                  <div className="text-xs text-gray-400">
                    {set.skillId ? "playbook · " : ""}
                    {set.channelHint} · {set.variants.length} variants
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <section className="space-y-4">
        {!selected ? (
          <div className="rounded-xl border border-dashed border-gray-700 p-10 text-center text-sm text-gray-500">
            Run a playbook or generate assets to preview headlines, CTAs,
            creatives, targeting, schedule, and UTM-tagged landing links.
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-white">
                  {selected.skillName ?? intentLabel(selected.intent)}
                </h2>
                <p className="text-xs text-gray-400">
                  utm_source={selected.utmSource} · utm_medium=
                  {selected.utmMedium} · utm_campaign={selected.utmCampaign}
                  {selected.copySource ? ` · copy: ${selected.copySource}` : ""}
                  {selected.skillId ? ` · skill: ${selected.skillId}` : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {selected.channelHint === "meta" && launchChannels.meta && (
                  <button
                    type="button"
                    onClick={() => onLaunch("meta", selected.id)}
                    disabled={isPending}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                  >
                    <Megaphone className="size-3.5" aria-hidden />
                    Launch on Meta (${defaultDailyBudget}/day)
                  </button>
                )}
                {selected.channelHint === "linkedin" &&
                  launchChannels.linkedin && (
                    <button
                      type="button"
                      onClick={() => onLaunch("linkedin", selected.id)}
                      disabled={isPending}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                    >
                      <Megaphone className="size-3.5" aria-hidden />
                      Launch on LinkedIn (${defaultDailyBudget}/day)
                    </button>
                  )}
                {selected.channelHint === "google" && launchChannels.google && (
                  <button
                    type="button"
                    onClick={() => onLaunch("google", selected.id)}
                    disabled={isPending}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                  >
                    <Megaphone className="size-3.5" aria-hidden />
                    Launch on Google Ads (${defaultDailyBudget}/day)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onExport(selected.id)}
                  disabled={isPending}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                >
                  <Download className="size-3.5" aria-hidden />
                  Export JSON
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(selected.id)}
                  disabled={isPending}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-900/50 bg-red-950/40 px-3 py-1.5 text-sm text-red-300 hover:bg-red-950/70 disabled:opacity-50"
                >
                  <Trash2 className="size-3.5" aria-hidden />
                  Delete
                </button>
              </div>
            </div>

            {(selected.targeting || selected.schedule) && (
              <div className="grid gap-3 md:grid-cols-2">
                {selected.targeting && (
                  <div className="rounded-xl border border-gray-700 bg-gray-900/50 p-4 space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
                      Targeting suggestion
                    </h3>
                    <p className="text-sm text-white">
                      {selected.targeting.audienceSummary}
                    </p>
                    <p className="text-xs text-gray-400">
                      Channel: {selected.targeting.channelHint}
                      {selected.targeting.ageRange
                        ? ` · ages ${selected.targeting.ageRange.min}–${selected.targeting.ageRange.max}`
                        : ""}
                    </p>
                    {selected.targeting.geo &&
                      selected.targeting.geo.length > 0 && (
                        <p className="text-xs text-gray-400">
                          Geo: {selected.targeting.geo.join(" · ")}
                        </p>
                      )}
                    <p className="text-xs text-gray-400">
                      Interests: {selected.targeting.interests.join(", ")}
                    </p>
                    {selected.targeting.notes && (
                      <p className="text-xs text-gray-500">
                        {selected.targeting.notes}
                      </p>
                    )}
                  </div>
                )}
                {selected.schedule && (
                  <div className="rounded-xl border border-gray-700 bg-gray-900/50 p-4 space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
                      Suggested schedule
                    </h3>
                    <p className="text-sm text-white">
                      {formatWhen(
                        selected.schedule.startAt,
                        selected.schedule.timezone,
                      )}{" "}
                      →{" "}
                      {formatWhen(
                        selected.schedule.endAt,
                        selected.schedule.timezone,
                      )}{" "}
                      <span className="text-gray-400">
                        ({selected.schedule.timezone})
                      </span>
                    </p>
                    <p className="text-xs text-gray-400">
                      {selected.schedule.rationale}
                    </p>
                    {selected.schedule.phases &&
                      selected.schedule.phases.length > 0 && (
                        <ul className="space-y-1 text-xs text-gray-400">
                          {selected.schedule.phases.map((phase) => (
                            <li key={phase.name}>
                              <span className="text-gray-200">
                                {phase.name}
                              </span>
                              : {formatWhen(phase.startAt)} –{" "}
                              {formatWhen(phase.endAt)}
                              {phase.note ? ` — ${phase.note}` : ""}
                            </li>
                          ))}
                        </ul>
                      )}
                  </div>
                )}
              </div>
            )}

            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {selected.variants.map((v) => (
                <article
                  key={v.id}
                  className="flex flex-col rounded-xl border border-gray-700 bg-gray-900/60 overflow-hidden"
                >
                  {v.imageUrl ? (
                    <div
                      className="relative bg-gray-800"
                      style={{ aspectRatio: "1.91 / 1" }}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={v.imageUrl}
                        alt={v.headline}
                        className="h-full w-full object-cover"
                      />
                      {v.imageProvider && (
                        <span className="absolute bottom-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-gray-200">
                          {v.imageProvider}
                        </span>
                      )}
                    </div>
                  ) : (
                    <div
                      className="flex items-center justify-center bg-gray-800 text-xs text-gray-500"
                      style={{ aspectRatio: "1.91 / 1" }}
                    >
                      No creative
                    </div>
                  )}
                  <div className="flex flex-1 flex-col gap-2 p-4">
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-gray-500">
                        Headline
                      </p>
                      <p className="font-semibold text-white">{v.headline}</p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-gray-500">
                        Body
                      </p>
                      <p className="text-sm text-gray-300">{v.body}</p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-gray-500">
                        CTA
                      </p>
                      <p className="text-sm font-medium text-purple-300">
                        {v.cta}
                      </p>
                    </div>
                    <div className="mt-auto space-y-1 pt-2 border-t border-gray-800">
                      <p className="text-[10px] uppercase tracking-wider text-gray-500">
                        Landing (UTM)
                      </p>
                      <a
                        href={v.landingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="break-all text-xs text-blue-400 hover:underline inline-flex items-start gap-1"
                      >
                        <ExternalLink
                          className="size-3 shrink-0 mt-0.5"
                          aria-hidden
                        />
                        {v.landingUrl}
                      </a>
                      <button
                        type="button"
                        onClick={() => onCopyText(v.landingUrl, "Landing URL")}
                        className="inline-flex items-center gap-1 text-xs text-gray-400 hover:text-gray-200"
                      >
                        <Copy className="size-3" aria-hidden />
                        Copy URL
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
