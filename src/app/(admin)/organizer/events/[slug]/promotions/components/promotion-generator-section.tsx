/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Loader2, Sparkles } from "lucide-react";
import type {
  CampaignIntent,
  ChannelHint,
  LandingTarget,
} from "@/lib/promotions/types";
import {
  CHANNEL_OPTIONS,
  INTENT_OPTIONS,
  LANDING_OPTIONS,
} from "../promotions-client-types";

export function PromotionGeneratorSection({
  intent,
  landingTarget,
  channelHint,
  count,
  brief,
  includeCreative,
  isPending,
  onIntentChange,
  onLandingTargetChange,
  onChannelHintChange,
  onCountChange,
  onBriefChange,
  onIncludeCreativeChange,
  onGenerate,
}: {
  intent: CampaignIntent;
  landingTarget: LandingTarget;
  channelHint: ChannelHint;
  count: number;
  brief: string;
  includeCreative: boolean;
  isPending: boolean;
  onIntentChange: (intent: CampaignIntent) => void;
  onLandingTargetChange: (target: LandingTarget) => void;
  onChannelHintChange: (channel: ChannelHint) => void;
  onCountChange: (count: number) => void;
  onBriefChange: (brief: string) => void;
  onIncludeCreativeChange: (include: boolean) => void;
  onGenerate: () => void;
}) {
  return (
    <section className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-4">
      <h2 className="text-sm font-semibold text-white flex items-center gap-2">
        <Sparkles className="size-4 text-purple-400" aria-hidden />
        Generate single-intent variants
      </h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <label className="block space-y-1.5 text-sm">
          <span className="text-gray-300">Campaign intent</span>
          <select
            value={intent}
            onChange={(e) => onIntentChange(e.target.value as CampaignIntent)}
            className="w-full rounded-lg border border-gray-600 bg-gray-900 px-3 py-2 text-white"
          >
            {INTENT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1.5 text-sm">
          <span className="text-gray-300">Landing page</span>
          <select
            value={landingTarget}
            onChange={(e) =>
              onLandingTargetChange(e.target.value as LandingTarget)
            }
            className="w-full rounded-lg border border-gray-600 bg-gray-900 px-3 py-2 text-white"
          >
            {LANDING_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1.5 text-sm">
          <span className="text-gray-300">
            Channel packaging hint (does not publish)
          </span>
          <select
            value={channelHint}
            onChange={(e) => onChannelHintChange(e.target.value as ChannelHint)}
            className="w-full rounded-lg border border-gray-600 bg-gray-900 px-3 py-2 text-white"
          >
            {CHANNEL_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1.5 text-sm">
          <span className="text-gray-300">Variants</span>
          <select
            value={count}
            onChange={(e) => onCountChange(Number(e.target.value))}
            className="w-full rounded-lg border border-gray-600 bg-gray-900 px-3 py-2 text-white"
          >
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="block space-y-1.5 text-sm">
        <span className="text-gray-300">Optional brief</span>
        <textarea
          value={brief}
          onChange={(e) => onBriefChange(e.target.value)}
          rows={2}
          maxLength={1500}
          placeholder="e.g. Emphasize early-bird ends Friday; highlight enterprise track."
          className="w-full rounded-lg border border-gray-600 bg-gray-900 px-3 py-2 text-white placeholder:text-gray-500"
        />
      </label>
      <label className="flex items-center gap-2 text-sm text-gray-300">
        <input
          type="checkbox"
          checked={includeCreative}
          onChange={(e) => onIncludeCreativeChange(e.target.checked)}
          className="rounded border-gray-600"
        />
        Generate matching creative images (Nano Banana when configured;
        otherwise B22-style prompt + placeholder)
      </label>
      <button
        type="button"
        onClick={onGenerate}
        disabled={isPending}
        className="inline-flex items-center gap-2 rounded-lg bg-purple-600 px-4 py-2 text-sm font-medium text-white hover:bg-purple-500 disabled:opacity-50"
      >
        {isPending ? (
          <Loader2 className="size-4 animate-spin" aria-hidden />
        ) : (
          <Sparkles className="size-4" aria-hidden />
        )}
        Generate ad assets
      </button>
    </section>
  );
}
